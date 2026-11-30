import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, statSync } from "node:fs"
import * as nodeModule from "node:module"
import { createRequire } from "node:module"
import { dirname, resolve } from "node:path"
import test from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"

type ResolveHookContext = {
  parentURL?: string
}

type ResolveHookResult = {
  shortCircuit?: boolean
  url: string
}

type NextResolveFn = (
  specifier: string,
  context: ResolveHookContext
) => ResolveHookResult

type LoadHookResult = {
  format: string
  shortCircuit?: boolean
  source: string
}

type NextLoadFn = (url: string, context: unknown) => LoadHookResult

type RegisterHooksFn = (hooks: {
  resolve: (
    specifier: string,
    context: ResolveHookContext,
    nextResolve: NextResolveFn
  ) => ResolveHookResult
  load?: (
    url: string,
    context: unknown,
    nextLoad: NextLoadFn
  ) => LoadHookResult
}) => void

const registerModuleHooks = (
  nodeModule as unknown as { registerHooks: RegisterHooksFn }
).registerHooks

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const srcRoot = resolve(repoRoot, "src")
const requireFromRepo = createRequire(import.meta.url)
const ts = requireFromRepo("typescript") as typeof import("typescript")

/** 확장자 없는 TS 경로를 실제 파일 또는 디렉터리 index.ts로 연결한다. */
function resolveTsCandidate(basePath: string): string | undefined {
  for (const candidate of [
    basePath,
    `${basePath}.ts`,
    `${basePath}.tsx`,
    resolve(basePath, "index.ts"),
    resolve(basePath, "index.tsx"),
  ]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return pathToFileURL(candidate).href
    }
  }

  return undefined
}

registerModuleHooks({
  /** 테스트 프로세스 안에서 Next `@/*` 별칭과 TS 상대 경로를 해석한다. */
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/navigation" || specifier === "next/link") {
      return nextResolve(`${specifier}.js`, context)
    }

    if (specifier.startsWith("@/")) {
      const target = resolveTsCandidate(resolve(srcRoot, specifier.slice(2)))
      if (target) {
        return { shortCircuit: true, url: target }
      }
    }

    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL?.startsWith("file:")
    ) {
      const parentDir = dirname(fileURLToPath(context.parentURL))
      const target = resolveTsCandidate(resolve(parentDir, specifier))
      if (target) {
        return { shortCircuit: true, url: target }
      }
    }

    return nextResolve(specifier, context)
  },
  /** slice 공개 index.ts가 `.tsx` UI 모듈을 함께 공개해도 Node 테스트에서 읽을 수 있도록 변환한다. */
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && url.endsWith(".tsx")) {
      const rawSource = readFileSync(fileURLToPath(url), "utf8")
      const transpiled = ts.transpileModule(rawSource, {
        compilerOptions: {
          jsx: ts.JsxEmit.ReactJSX,
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
        },
        fileName: fileURLToPath(url),
      })

      return {
        format: "module",
        shortCircuit: true,
        source: transpiled.outputText,
      }
    }

    return nextLoad(url, context)
  },
})

const {
  ApiError,
  apiRequest,
  registerMountedScreenOwner,
  runWithVerifiedBrowserSessionActor,
  subscribeAuthSession,
  verifyActiveBrowserSessionActor,
} = await import("../../src/shared/api/index.ts")
const {
  authApiPaths,
  authErrorCodes,
  isRefreshExcludedAuthPathname,
  isUnauthorizedAuthErrorCode,
} = await import("../../src/shared/config/index.ts")
const { mapProjectEditorError } = await import(
  "../../src/features/project/project-editor/index.ts"
)

type RecordedCall = {
  body: RequestInit["body"]
  cache: RequestCache | undefined
  contentType: string | null
  credentials: RequestCredentials | undefined
  method: string
  url: string
}

/**
 * JSON 응답 객체를 생성한다.
 * @param status HTTP 상태 코드
 * @param payload 직렬화할 JSON 값
 * @returns fetch Response 인스턴스
 */
function jsonResponse(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    headers: { "content-type": "application/json" },
    status,
  })
}

/**
 * 브라우저 런타임(`globalThis.window`)과 커스텀 `fetch`를 격리 실행한 뒤 항상 원상 복구한다.
 * @param fn 브라우저 시뮬레이션 콜백
 */
async function withBrowserRuntime(fn: () => Promise<void>): Promise<void> {
  const originalWindow = (globalThis as { window?: unknown }).window
  const originalFetch = globalThis.fetch
  ;(globalThis as { window?: unknown }).window = {}

  try {
    await fn()
  } finally {
    globalThis.fetch = originalFetch
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window
    } else {
      ;(globalThis as { window?: unknown }).window = originalWindow
    }
  }
}

test("1·2·3단계: 정상 로그인, credentials 유지, ACCESS_TOKEN_EXPIRED 시 자동 Refresh 및 GET/JSON/FormData/204 재시도를 검증한다", async () => {
  await withBrowserRuntime(async () => {
    const calls: RecordedCall[] = []
    const events: string[] = []
    const unsubscribe = subscribeAuthSession((event) => {
      events.push(
        event.type === "cleared" ? `cleared:${event.reason}` : event.type
      )
    })

    try {
      let tokenState: "valid" | "expired" = "valid"

      globalThis.fetch = async (input, init) => {
        const url = String(input)
        const headers = new Headers(init?.headers)
        calls.push({
          body: init?.body,
          cache: init?.cache,
          contentType: headers.get("content-type"),
          credentials: init?.credentials,
          method: (init?.method ?? "GET").toUpperCase(),
          url,
        })

        if (url === authApiPaths.login) {
          return jsonResponse(200, {
            data: {
              email: "student@syu.ac.kr",
              id: 1,
              universityVerified: true,
            },
            success: true,
          })
        }

        if (url === authApiPaths.refresh) {
          tokenState = "valid"
          return jsonResponse(200, {
            data: {
              email: "student@syu.ac.kr",
              id: 1,
              universityVerified: true,
            },
            success: true,
          })
        }

        if (tokenState === "expired") {
          return jsonResponse(401, {
            code: authErrorCodes.accessTokenExpired,
            message: "Access Token이 만료되었습니다.",
            success: false,
          })
        }

        if (
          (url === "/api/users/me" || url === "/api/projects/files/501") &&
          init?.method === "DELETE"
        ) {
          return new Response(null, { status: 204 })
        }

        if (url.startsWith("/api/projects/77/files")) {
          const uploadedForm = init?.body as FormData
          const uploadedFile = uploadedForm.get("file") as File
          const text = await uploadedFile.text()
          return jsonResponse(200, {
            data: {
              fileId: 501,
              fileName: uploadedFile.name,
              size: text.length,
            },
            success: true,
          })
        }

        return jsonResponse(200, {
          data: {
            email: "student@syu.ac.kr",
            id: 1,
            ok: true,
            universityVerified: true,
            url,
          },
          success: true,
        })
      }

      // 1. 정상 로그인 및 인증 이벤트 발행 확인
      const loginRes = await apiRequest<{ id: number }>(authApiPaths.login, {
        body: { idToken: "google-id-token" },
        method: "POST",
      })
      assert.equal(loginRes.success, true)
      assert.equal(loginRes.data?.id, 1)
      assert.deepEqual(events, ["authenticated"])
      assert.equal(calls[0].credentials, "include")

      // 2. 만료 상태에서 GET 요청 -> Refresh 호출 -> 1회 재시도 성공
      calls.length = 0
      tokenState = "expired"
      const meRes = await apiRequest<{ ok: boolean }>("/api/users/me")
      assert.equal(meRes.data?.ok, true)
      assert.deepEqual(
        calls.map((c) => `${c.method} ${c.url} (${c.credentials})`),
        [
          "GET /api/users/me (include)",
          "POST /api/auth/refresh (include)",
          "GET /api/users/me (include)",
        ]
      )
      assert.equal(calls[1].cache, "no-store")

      // 3. FormData 업로드 만료 시 multipart 본문 손실 없이 재시도 성공 (application/json 미주입 확인)
      calls.length = 0
      tokenState = "expired"
      const formData = new FormData()
      formData.append(
        "file",
        new File(["binary-image-payload"], "cover.png", { type: "image/png" })
      )
      const uploadRes = await apiRequest<{
        fileId: number
        fileName: string
        size: number
      }>("/api/projects/77/files?purpose=THUMBNAIL", {
        body: formData,
        method: "POST",
      })
      assert.deepEqual(uploadRes.data, {
        fileId: 501,
        fileName: "cover.png",
        size: "binary-image-payload".length,
      })
      assert.equal(calls.length, 4)
      assert.equal(calls[0].contentType, null)
      assert.equal(calls[3].contentType, null)

      // 4-A. 일반 204 No Content 엔드포인트(첨부 파일 삭제)는 만료 후 Refresh + 실시간 쿠키 주체 확인 + 1회 재시도로 정상 복구된다.
      calls.length = 0
      events.length = 0
      tokenState = "expired"
      const fileDeleteRes = await apiRequest("/api/projects/files/501", {
        method: "DELETE",
      })
      assert.deepEqual(fileDeleteRes, { success: true })
      assert.equal(calls.length, 4)
      assert.deepEqual(events, [])

      // 4-B. 비가역 계정 수명주기 요청인 회원 탈퇴(DELETE /api/users/me)는 자동 Refresh/재시도 대상에서 제외되며, 유효 세션에서 성공 시 세션 해제 이벤트를 발행한다.
      calls.length = 0
      events.length = 0
      tokenState = "expired"
      await assert.rejects(
        () => apiRequest("/api/users/me", { method: "DELETE" }),
        (err: unknown) =>
          err instanceof ApiError &&
          err.status === 401 &&
          err.code === authErrorCodes.accessTokenExpired
      )
      assert.equal(calls.length, 1)
      assert.deepEqual(events, [])

      calls.length = 0
      tokenState = "valid"
      const withdrawRes = await apiRequest("/api/users/me", {
        method: "DELETE",
      })
      assert.deepEqual(withdrawRes, { success: true })
      assert.equal(calls.length, 2)
      assert.deepEqual(events, ["cleared:logged-out"])

      // 5. 일회성 ReadableStream 본문은 첫 전송에서 소비되므로 자동 재시도하지 않는다.
      calls.length = 0
      tokenState = "expired"
      const oneShotStream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("chunk"))
          controller.close()
        },
      })
      await assert.rejects(
        () =>
          apiRequest("/api/projects/77", {
            body: oneShotStream,
            method: "PATCH",
          }),
        (err: unknown) =>
          err instanceof ApiError &&
          err.status === 401 &&
          err.code === authErrorCodes.accessTokenExpired
      )
      assert.equal(calls.length, 1)

      // 6. success 필드가 생략된 401 JSON({"code":"ACCESS_TOKEN_EXPIRED"})도 코드를 보존해 자동 Refresh를 수행한다.
      calls.length = 0
      let rawErrorExpired = true
      globalThis.fetch = async (input, init) => {
        const url = String(input)
        calls.push({
          body: init?.body,
          cache: init?.cache,
          contentType: new Headers(init?.headers).get("content-type"),
          credentials: init?.credentials,
          method: (init?.method ?? "GET").toUpperCase(),
          url,
        })

        if (url === authApiPaths.refresh) {
          rawErrorExpired = false
          return jsonResponse(200, {
            data: { email: "student@syu.ac.kr", id: 1, universityVerified: true },
            success: true,
          })
        }

        if (rawErrorExpired) {
          return jsonResponse(401, {
            code: authErrorCodes.accessTokenExpired,
            message: "만료 토큰(무-success wrapper)",
          })
        }

        return jsonResponse(200, { data: { recovered: true }, success: true })
      }

      const rawErrorRecovered = await apiRequest<{ recovered: boolean }>("/api/users/me")
      assert.equal(rawErrorRecovered.data?.recovered, true)
      assert.equal(calls.length, 3)

      // 7. Refresh HTTP 200 응답이 비JSON(HTML 등)이거나 명시적 success: false면 유효 재발급으로 인정하지 않고 원 요청을 재전송하지 않는다.
      calls.length = 0
      events.length = 0
      globalThis.fetch = async (input, init) => {
        const url = String(input)
        calls.push({
          body: init?.body,
          cache: init?.cache,
          contentType: new Headers(init?.headers).get("content-type"),
          credentials: init?.credentials,
          method: (init?.method ?? "GET").toUpperCase(),
          url,
        })

        if (url === authApiPaths.refresh) {
          return new Response("<html>Gateway</html>", {
            headers: { "content-type": "text/html" },
            status: 200,
          })
        }

        return jsonResponse(401, {
          code: authErrorCodes.accessTokenExpired,
          message: "Access Token 만료",
          success: false,
        })
      }

      await assert.rejects(
        () => apiRequest("/api/users/me"),
        (err: unknown) =>
          err instanceof ApiError &&
          err.status === 200 &&
          err.message === "서버 응답 형식이 올바르지 않습니다."
      )
      assert.equal(calls.length, 2)
      assert.deepEqual(events, [])
    } finally {
      unsubscribe()
    }
  })
})

test("4단계 Single-flight: 동시 다중 ACCESS_TOKEN_EXPIRED 발생 시 Refresh는 단 1회만 호출되고 대기 요청 전원이 각 1회씩 재시도된다", async () => {
  await withBrowserRuntime(async () => {
    const calls: string[] = []
    let releaseRefresh!: () => void
    let refreshed = false

    globalThis.fetch = async (input, init) => {
      const url = String(input)
      const method = (init?.method ?? "GET").toUpperCase()
      calls.push(`${method} ${url}`)

      if (url === authApiPaths.refresh) {
        await new Promise<void>((resolve) => {
          releaseRefresh = resolve
        })
        refreshed = true
        return jsonResponse(200, {
          data: { email: "s@syu.ac.kr", id: 1, universityVerified: true },
          success: true,
        })
      }

      if (!refreshed) {
        return jsonResponse(401, {
          code: authErrorCodes.accessTokenExpired,
          message: "만료됨",
          success: false,
        })
      }

      return jsonResponse(200, {
        data: { path: url },
        success: true,
      })
    }

    const pendingRequests = [
      apiRequest<{ path: string }>("/api/users/me"),
      apiRequest<{ path: string }>("/api/projects/2"),
      apiRequest<{ path: string }>("/api/profile"),
      apiRequest<{ path: string }>("/api/users/me/portfolios?page=0&size=8"),
    ]

    // 모든 초기 요청이 401을 받아 단일 Refresh에 합류할 때까지 마이크로태스크를 진행시킨다.
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(
      calls.filter((entry) => entry === "POST /api/auth/refresh").length,
      1,
      "동시 만료 요청 중 POST /api/auth/refresh는 정확히 1회만 실행되어야 합니다."
    )

    releaseRefresh()
    const results = await Promise.all(pendingRequests)

    assert.deepEqual(
      results.map((item) => item.data?.path),
      [
        "/api/users/me",
        "/api/projects/2",
        "/api/profile",
        "/api/users/me/portfolios?page=0&size=8",
      ]
    )
    assert.equal(
      calls.filter((entry) => entry === "POST /api/auth/refresh").length,
      1
    )
    assert.equal(calls.length, 4 + 1 + 4)

    // 이전 Single-flight Promise가 정상 해제되어 이후 새 만료에서도 다시 1회 Refresh가 동작하는지 확인한다.
    refreshed = false
    calls.length = 0
    const nextPromise = apiRequest<{ path: string }>("/api/users/me")
    await new Promise((resolve) => setTimeout(resolve, 10))
    releaseRefresh()
    const nextResult = await nextPromise
    assert.equal(nextResult.data?.path, "/api/users/me")
    assert.equal(
      calls.filter((entry) => entry === "POST /api/auth/refresh").length,
      1
    )

    // 동시에 출발한 두 요청 중 두 번째 401이 첫 Refresh 완료 이후 뒤늦게 도착하더라도 중복 Refresh를 호출하지 않고 새 토큰으로 1회 재시도한다.
    refreshed = false
    calls.length = 0
    let releaseDelayed401!: () => void
    let slowFirstAttemptSeen = false

    globalThis.fetch = async (input, init) => {
      const url = String(input)
      const method = (init?.method ?? "GET").toUpperCase()
      calls.push(`${method} ${url}`)

      if (url === authApiPaths.refresh) {
        refreshed = true
        return jsonResponse(200, {
          data: { email: "s@syu.ac.kr", id: 1, universityVerified: true },
          success: true,
        })
      }

      if (url === "/api/projects/slow" && !slowFirstAttemptSeen) {
        slowFirstAttemptSeen = true
        await new Promise<void>((resolve) => {
          releaseDelayed401 = resolve
        })
        return jsonResponse(401, {
          code: authErrorCodes.accessTokenExpired,
          message: "같은 구 토큰으로 보낸 지연 401",
          success: false,
        })
      }

      if (!refreshed) {
        return jsonResponse(401, {
          code: authErrorCodes.accessTokenExpired,
          message: "만료됨",
          success: false,
        })
      }

      return jsonResponse(200, { data: { path: url }, success: true })
    }

    const fastReq = apiRequest<{ path: string }>("/api/projects/fast")
    const slowReq = apiRequest<{ path: string }>("/api/projects/slow")

    const fastRes = await fastReq
    assert.equal(fastRes.data?.path, "/api/projects/fast")
    assert.equal(
      calls.filter((entry) => entry === "POST /api/auth/refresh").length,
      1
    )

    releaseDelayed401()
    const slowRes = await slowReq
    assert.equal(slowRes.data?.path, "/api/projects/slow")
    assert.equal(
      calls.filter((entry) => entry === "POST /api/auth/refresh").length,
      1,
      "첫 Refresh 완료 후 뒤늦게 도착한 동시 요청의 401은 중복 Refresh를 호출하지 않아야 합니다."
    )
  })
})

test("5·6단계 비재발급 코드 분기: ACCESS_TOKEN_INVALID, AUTH_REQUIRED, UNAUTHORIZED, 무코드 401은 자동 Refresh를 실행하지 않는다", async () => {
  await withBrowserRuntime(async () => {
    const events: string[] = []
    const unsubscribe = subscribeAuthSession((event) => {
      events.push(event.type)
    })

    try {
      for (const code of [
        authErrorCodes.accessTokenInvalid,
        authErrorCodes.authRequired,
        authErrorCodes.unauthorized,
        undefined,
      ]) {
        const calls: string[] = []

        globalThis.fetch = async (input, init) => {
          const url = String(input)
          calls.push(`${(init?.method ?? "GET").toUpperCase()} ${url}`)
          return jsonResponse(401, {
            ...(code ? { code } : {}),
            message: "인증 오류",
            success: false,
          })
        }

        await assert.rejects(
          () => apiRequest("/api/users/me"),
          (error: unknown) =>
            error instanceof ApiError &&
            error.status === 401 &&
            error.code === code
        )

        assert.deepEqual(calls, ["GET /api/users/me"])
      }

      // Refresh API 401이 아닌 일반 요청 401만으로는 session-expired 초기화 이벤트를 발행하지 않는다.
      assert.deepEqual(events, [])
    } finally {
      unsubscribe()
    }
  })

  // 에디터 오류 매퍼는 세분화된 4개 인증 코드 모두를 로그인 복귀 다이얼로그로 매핑한다.
  assert.equal(isUnauthorizedAuthErrorCode("ACCESS_TOKEN_EXPIRED"), true)
  assert.equal(isUnauthorizedAuthErrorCode("ACCESS_TOKEN_INVALID"), true)
  assert.equal(isUnauthorizedAuthErrorCode("AUTH_REQUIRED"), true)
  assert.equal(isUnauthorizedAuthErrorCode("UNAUTHORIZED"), true)
  assert.equal(isUnauthorizedAuthErrorCode("PROJECT_FORBIDDEN"), false)

  for (const code of [
    authErrorCodes.accessTokenExpired,
    authErrorCodes.accessTokenInvalid,
    authErrorCodes.authRequired,
    authErrorCodes.unauthorized,
  ]) {
    const mapped = mapProjectEditorError(
      new ApiError("인증 필요", 401, { code, success: false }, code),
      "save"
    )
    assert.equal(mapped.dialog.action, "login")

    // 5xx 서버 장애 응답에 인증 오류 코드 문자열이 섞여 있더라도 로그인 만료로 오판하지 않는다.
    const mapped503 = mapProjectEditorError(
      new ApiError("일시 장애", 503, { code, success: false }, code),
      "save"
    )
    assert.equal(mapped503.dialog.action, "close")
  }
})

test("7·8단계 Refresh 실패 분기: Refresh 401만 인증 상태를 1회 초기화하며, 네트워크 오류와 5xx는 초기화하지 않고 전파한다", async () => {
  await withBrowserRuntime(async () => {
    const events: string[] = []
    const unsubscribe = subscribeAuthSession((event) => {
      events.push(
        event.type === "cleared" ? `cleared:${event.reason}` : event.type
      )
    })

    try {
      // 7. 동시 요청 대기 중 Refresh 401 반환 -> session-expired 이벤트 단 1회 발행 & 원 요청 미재시도
      const calls401: string[] = []
      globalThis.fetch = async (input, init) => {
        const url = String(input)
        calls401.push(`${(init?.method ?? "GET").toUpperCase()} ${url}`)

        if (url === authApiPaths.refresh) {
          return jsonResponse(401, {
            code: authErrorCodes.authRequired,
            message: "Refresh Token이 만료되었습니다.",
            success: false,
          })
        }

        return jsonResponse(401, {
          code: authErrorCodes.accessTokenExpired,
          message: "Access Token 만료",
          success: false,
        })
      }

      const settled401 = await Promise.allSettled([
        apiRequest("/api/users/me"),
        apiRequest("/api/projects/2"),
        apiRequest("/api/profile"),
      ])

      for (const outcome of settled401) {
        assert.equal(outcome.status, "rejected")
        assert.equal(
          outcome.reason instanceof ApiError && outcome.reason.status === 401,
          true
        )
      }
      assert.deepEqual(events, ["cleared:session-expired"])
      assert.equal(
        calls401.filter((entry) => entry === "POST /api/auth/refresh").length,
        1
      )
      assert.equal(calls401.length, 4)

      // 7-B. Refresh 401로 이미 세션이 종료된 세대에서 뒤늦게 도착한 동시 요청의 401은 중복 Refresh나 중복 만료 이벤트를 일으키지 않는다.
      events.length = 0
      calls401.length = 0
      let releaseLate401AfterDeadSession!: () => void

      globalThis.fetch = async (input, init) => {
        const url = String(input)
        calls401.push(`${(init?.method ?? "GET").toUpperCase()} ${url}`)

        if (url === authApiPaths.refresh) {
          return jsonResponse(401, {
            code: authErrorCodes.authRequired,
            message: "Refresh Token 만료",
            success: false,
          })
        }

        if (url === "/api/projects/late-401") {
          await new Promise<void>((resolve) => {
            releaseLate401AfterDeadSession = resolve
          })
          return jsonResponse(401, {
            code: authErrorCodes.accessTokenExpired,
            message: "이미 만료된 세대의 지연 401",
            success: false,
          })
        }

        return jsonResponse(401, {
          code: authErrorCodes.accessTokenExpired,
          message: "Access Token 만료",
          success: false,
        })
      }

      const firstDeadReq = apiRequest("/api/users/me")
      const lateDeadReq = apiRequest("/api/projects/late-401")

      await assert.rejects(
        () => firstDeadReq,
        (error: unknown) => error instanceof ApiError && error.status === 401
      )
      assert.deepEqual(events, ["cleared:session-expired"])
      assert.equal(
        calls401.filter((entry) => entry === "POST /api/auth/refresh").length,
        1
      )

      releaseLate401AfterDeadSession()
      await assert.rejects(
        () => lateDeadReq,
        (error: unknown) => error instanceof ApiError && error.status === 401
      )
      assert.deepEqual(
        events,
        ["cleared:session-expired"],
        "이미 종료된 세대의 지연 401은 추가 session-expired 이벤트를 발행하지 않아야 합니다."
      )
      assert.equal(
        calls401.filter((entry) => entry === "POST /api/auth/refresh").length,
        1,
        "이미 Refresh 401이 난 세대의 지연 401은 중복 Refresh를 호출하지 않아야 합니다."
      )

      // 8-A. Refresh 서버 503 오류 -> 인증 상태 초기화 없음 & 503 ApiError 그대로 전파
      events.length = 0
      const calls503: string[] = []
      globalThis.fetch = async (input, init) => {
        const url = String(input)
        calls503.push(`${(init?.method ?? "GET").toUpperCase()} ${url}`)

        if (url === authApiPaths.refresh) {
          return new Response("Service Unavailable", {
            headers: { "content-type": "text/plain" },
            status: 503,
          })
        }

        return jsonResponse(401, {
          code: authErrorCodes.accessTokenExpired,
          message: "Access Token 만료",
          success: false,
        })
      }

      await assert.rejects(
        () => apiRequest("/api/users/me"),
        (error: unknown) => error instanceof ApiError && error.status === 503
      )
      assert.deepEqual(events, [])
      assert.deepEqual(calls503, [
        "GET /api/users/me",
        "POST /api/auth/refresh",
      ])

      // 8-B. Refresh 네트워크 실패(TypeError) -> 인증 상태 초기화 없음 & TypeError 그대로 전파
      events.length = 0
      const callsNet: string[] = []
      globalThis.fetch = async (input, init) => {
        const url = String(input)
        callsNet.push(`${(init?.method ?? "GET").toUpperCase()} ${url}`)

        if (url === authApiPaths.refresh) {
          throw new TypeError("Failed to fetch")
        }

        return jsonResponse(401, {
          code: authErrorCodes.accessTokenExpired,
          message: "Access Token 만료",
          success: false,
        })
      }

      await assert.rejects(
        () => apiRequest("/api/users/me"),
        (error: unknown) =>
          error instanceof TypeError && error.message === "Failed to fetch"
      )
      assert.deepEqual(events, [])
      assert.deepEqual(callsNet, [
        "GET /api/users/me",
        "POST /api/auth/refresh",
      ])
    } finally {
      unsubscribe()
    }
  })
})

test("9단계 무한 재시도·경합 방어: 인증 엔드포인트 제외, 재시도 후 재차 401 중단, AbortSignal 분리 취소, 로그아웃 경합 차단을 검증한다", async () => {
  assert.equal(isRefreshExcludedAuthPathname("/api/auth/login"), true)
  assert.equal(isRefreshExcludedAuthPathname("/api/auth/refresh/"), true)
  assert.equal(isRefreshExcludedAuthPathname("/api/auth/logout"), true)
  assert.equal(isRefreshExcludedAuthPathname("/api/auth/email/send"), false)
  assert.equal(isRefreshExcludedAuthPathname("/api/auth/email/verify"), false)

  await withBrowserRuntime(async () => {
    // 9-A. 인증 엔드포인트 자체(쿼리스트링·끝 슬래시 포함)가 ACCESS_TOKEN_EXPIRED를 반환해도 Refresh 호출 없음
    for (const excludedPath of [
      "/api/auth/refresh",
      "/api/auth/refresh?source=auto",
      "/api/auth/login?next=%2Fmypage",
      "/api/auth/logout/",
    ] as const) {
      const calls: string[] = []
      globalThis.fetch = async (input, init) => {
        calls.push(`${(init?.method ?? "GET").toUpperCase()} ${String(input)}`)
        return jsonResponse(401, {
          code: authErrorCodes.accessTokenExpired,
          message: "만료됨",
          success: false,
        })
      }

      await assert.rejects(
        () => apiRequest(excludedPath, { method: "POST" }),
        (error: unknown) => error instanceof ApiError && error.status === 401
      )
      assert.equal(calls.length, 1)
    }

    // 9-B. Refresh 성공 후 재시도 요청이 다시 ACCESS_TOKEN_EXPIRED를 반환해도 1회 재시도에서 즉시 중단
    const loopCalls: string[] = []
    globalThis.fetch = async (input, init) => {
      const url = String(input)
      loopCalls.push(`${(init?.method ?? "GET").toUpperCase()} ${url}`)

      if (url === authApiPaths.refresh) {
        return jsonResponse(200, {
          data: { email: "s@syu.ac.kr", id: 1, universityVerified: true },
          success: true,
        })
      }

      return jsonResponse(401, {
        code: authErrorCodes.accessTokenExpired,
        message: "여전히 만료됨",
        success: false,
      })
    }

    await assert.rejects(
      () => apiRequest("/api/users/me"),
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 401 &&
        error.code === authErrorCodes.accessTokenExpired
    )
    assert.deepEqual(loopCalls, [
      "GET /api/users/me",
      "POST /api/auth/refresh",
      "GET /api/users/me",
    ])

    // 9-C. 공유 Refresh 대기 중 한 요청의 AbortSignal이 취소되어도 다른 요청의 Refresh·재시도는 정상 완료
    const abortCalls: string[] = []
    let releaseSharedRefresh!: () => void
    let sharedRefreshed = false

    globalThis.fetch = async (input, init) => {
      const url = String(input)
      abortCalls.push(`${(init?.method ?? "GET").toUpperCase()} ${url}`)

      if (url === authApiPaths.refresh) {
        await new Promise<void>((resolve) => {
          releaseSharedRefresh = resolve
        })
        sharedRefreshed = true
        return jsonResponse(200, {
          data: { email: "s@syu.ac.kr", id: 1, universityVerified: true },
          success: true,
        })
      }

      if (!sharedRefreshed) {
        return jsonResponse(401, {
          code: authErrorCodes.accessTokenExpired,
          message: "만료됨",
          success: false,
        })
      }

      return jsonResponse(200, { data: { path: url }, success: true })
    }

    const controllerA = new AbortController()
    const requestA = apiRequest<{ path: string }>("/api/projects/1", {
      signal: controllerA.signal,
    })
    const requestB = apiRequest<{ path: string }>("/api/projects/2")

    await new Promise((resolve) => setTimeout(resolve, 15))
    controllerA.abort()

    await assert.rejects(
      () => requestA,
      (error: unknown) => error instanceof Error && error.name === "AbortError"
    )

    releaseSharedRefresh()
    const resultB = await requestB
    assert.equal(resultB.data?.path, "/api/projects/2")
    assert.deepEqual(abortCalls, [
      "GET /api/projects/1",
      "GET /api/projects/2",
      "POST /api/auth/refresh",
      "GET /api/projects/2",
    ])

    // 이미 취소된(pre-aborted) signal로 호출된 요청은 Refresh를 절대 시작하지 않는다.
    abortCalls.length = 0
    sharedRefreshed = false
    const preAbortedController = new AbortController()
    preAbortedController.abort()
    await assert.rejects(
      () =>
        apiRequest("/api/projects/1", {
          signal: preAbortedController.signal,
        }),
      (error: unknown) => error instanceof ApiError && error.status === 401
    )
    assert.deepEqual(abortCalls, ["GET /api/projects/1"])

    // 9-C-2. 요청 시작 당시 확인된 사용자 ID가 없는 새 탭 상태(actorIdAtStart === null)에서 발생한 쓰기/삭제 요청은 미검증 세션으로 자동 재시도하지 않는다.
    await withBrowserRuntime(async () => {
      const unknownActorWriteCalls: string[] = []
      globalThis.fetch = async (input, init) => {
        unknownActorWriteCalls.push(
          `${(init?.method ?? "GET").toUpperCase()} ${String(input)}`
        )
        return jsonResponse(401, {
          code: authErrorCodes.accessTokenExpired,
          message: "만료됨",
          success: false,
        })
      }
      await assert.rejects(
        () =>
          apiRequest("/api/profile", {
            body: { nickname: "미확인주체쓰기" },
            method: "PATCH",
          }),
        (error: unknown) => error instanceof ApiError && error.status === 401
      )
      assert.deepEqual(unknownActorWriteCalls, ["PATCH /api/profile"])
    })

    // 9-D. Refresh 대기 도중 명시적 로그아웃이 시작되면 진행 중인 Refresh fetch가 즉시 abort되고 만료 전 쓰기 요청도 재전송하지 않는다.
    const logoutRaceCalls: string[] = []
    let capturedRefreshSignal: AbortSignal | null | undefined

    globalThis.fetch = async (input, init) => {
      const url = String(input)
      const method = (init?.method ?? "GET").toUpperCase()
      logoutRaceCalls.push(`${method} ${url}`)

      if (url === "/api/users/me" && method === "GET") {
        return jsonResponse(200, {
          data: { email: "s@syu.ac.kr", id: 1, universityVerified: true },
          success: true,
        })
      }

      if (url === authApiPaths.logout) {
        return jsonResponse(200, { message: "로그아웃 완료", success: true })
      }

      if (url === authApiPaths.refresh) {
        capturedRefreshSignal = init?.signal
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => {
              const abortErr = new Error("Refresh aborted by logout")
              abortErr.name = "AbortError"
              reject(abortErr)
            },
            { once: true }
          )
        })
      }

      return jsonResponse(401, {
        code: authErrorCodes.accessTokenExpired,
        message: "만료됨",
        success: false,
      })
    }

    await apiRequest("/api/users/me")
    const pendingWrite = apiRequest("/api/projects/77", {
      body: { title: "초안" },
      method: "PATCH",
    })
    await new Promise((resolve) => setTimeout(resolve, 15))
    assert.equal(capturedRefreshSignal?.aborted, false)

    await apiRequest(authApiPaths.logout, { method: "POST" })
    assert.equal(
      capturedRefreshSignal?.aborted,
      true,
      "로그아웃이 시작되면 진행 중인 POST /api/auth/refresh 네트워크 요청 자체가 즉시 abort되어야 합니다."
    )

    await assert.rejects(
      () => pendingWrite,
      (error: unknown) => error instanceof ApiError && error.status === 401
    )
    assert.equal(
      logoutRaceCalls.filter((entry) => entry === "PATCH /api/projects/77")
        .length,
      1,
      "로그아웃 이후에는 만료 전 쓰기 요청이 재전송되지 않아야 합니다."
    )

    // 9-E. 계정 전환(login) 경합 방어: 계정 A의 쓰기 요청이 Refresh 대기 중이거나 지연 401을 받을 때 계정 B로 로그인하면 A의 쓰기가 B의 세션으로 재전송되지 않는다.
    const switchCalls: string[] = []
    let releaseDelayedUserA401!: () => void
    let sawFirstProfilePatch = false

    globalThis.fetch = async (input, init) => {
      const url = String(input)
      const method = (init?.method ?? "GET").toUpperCase()
      switchCalls.push(`${method} ${url}`)

      if (url === "/api/users/me" && method === "GET") {
        return jsonResponse(200, {
          data: { email: "userA@syu.ac.kr", id: 1, universityVerified: true },
          success: true,
        })
      }

      if (url === authApiPaths.login) {
        return jsonResponse(200, {
          data: { email: "userB@syu.ac.kr", id: 2, universityVerified: true },
          success: true,
        })
      }

      if (url === authApiPaths.refresh) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => {
              const abortErr = new Error("Refresh aborted by login")
              abortErr.name = "AbortError"
              reject(abortErr)
            },
            { once: true }
          )
        })
      }

      if (url === "/api/profile" && !sawFirstProfilePatch) {
        sawFirstProfilePatch = true
        return jsonResponse(401, {
          code: authErrorCodes.accessTokenExpired,
          message: "계정 A 만료",
          success: false,
        })
      }

      if (url === "/api/profile?delayed=1") {
        await new Promise<void>((resolve) => {
          releaseDelayedUserA401 = resolve
        })
        return jsonResponse(401, {
          code: authErrorCodes.accessTokenExpired,
          message: "계정 A 지연 만료",
          success: false,
        })
      }

      return jsonResponse(200, { data: { updated: true }, success: true })
    }

    await apiRequest("/api/users/me")
    const userAWaitingRefresh = apiRequest("/api/profile", {
      body: { nickname: "계정A닉네임" },
      method: "PATCH",
    })
    const userADelayed401 = apiRequest("/api/profile?delayed=1", {
      body: { nickname: "계정A지연닉네임" },
      method: "PATCH",
    })

    await new Promise((resolve) => setTimeout(resolve, 15))
    await apiRequest(authApiPaths.login, {
      body: { idToken: "user-b-google-token" },
      method: "POST",
    })

    await assert.rejects(
      () => userAWaitingRefresh,
      (error: unknown) => error instanceof ApiError && error.status === 401
    )

    releaseDelayedUserA401()
    await assert.rejects(
      () => userADelayed401,
      (error: unknown) => error instanceof ApiError && error.status === 401
    )

    assert.equal(
      switchCalls.filter((entry) => entry === "PATCH /api/profile").length,
      1,
      "계정 B 로그인 이후에는 계정 A의 프로필 수정이 절대 재전송되지 않아야 합니다."
    )
    assert.equal(
      switchCalls.filter((entry) => entry === "POST /api/auth/refresh").length,
      1,
      "계정 전환 이후 뒤늦게 도착한 이전 세대 401은 새 세션에서 Refresh를 시작하지 않아야 합니다."
    )

    // 9-F. 멀티탭 격리(BroadcastChannel + Refresh 응답 사용자 ID 대조): 다른 탭에서 계정 B로 로그인하면 현재 탭의 계정 A 쓰기가 절대 재전송되지 않는다.
    const crossTabCalls: string[] = []
    let releaseCrossTabDelayed401!: () => void

    globalThis.fetch = async (input, init) => {
      const url = String(input)
      crossTabCalls.push(`${(init?.method ?? "GET").toUpperCase()} ${url}`)

      if (url === "/api/users/me") {
        return jsonResponse(200, {
          data: { email: "userA@syu.ac.kr", id: 1, universityVerified: true },
          success: true,
        })
      }

      if (url === "/api/profile?cross-tab=broadcast") {
        await new Promise<void>((resolve) => {
          releaseCrossTabDelayed401 = resolve
        })
        return jsonResponse(401, {
          code: authErrorCodes.accessTokenExpired,
          message: "탭1 계정 A 지연 401",
          success: false,
        })
      }

      return jsonResponse(200, { data: { updated: true }, success: true })
    }

    // 탭1이 계정 A(id=1)로 조회 중임을 확인
    await apiRequest("/api/users/me")
    const tab1WriteWithBroadcast = apiRequest(
      "/api/profile?cross-tab=broadcast",
      {
        body: { nickname: "탭1계정A수정" },
        method: "PATCH",
      }
    )

    // 별도 탭(모듈 메모리 비공유)에서 BroadcastChannel로 계정 B(id=2) 로그인 알림 전파
    const tab2Channel = new BroadcastChannel("campuspolio:auth-session")
    try {
      tab2Channel.postMessage({ actorId: 2, type: "authenticated" })
      await new Promise((resolve) => setTimeout(resolve, 20))

      releaseCrossTabDelayed401()
      await assert.rejects(
        () => tab1WriteWithBroadcast,
        (error: unknown) => error instanceof ApiError && error.status === 401
      )
      assert.equal(
        crossTabCalls.filter(
          (entry) => entry === "PATCH /api/profile?cross-tab=broadcast"
        ).length,
        1,
        "다른 탭에서 BroadcastChannel로 계정 전환이 전파되면 이전 탭의 쓰기가 재전송되지 않아야 합니다."
      )
      assert.equal(
        crossTabCalls.filter((entry) => entry === "POST /api/auth/refresh")
          .length,
        0
      )
    } finally {
      tab2Channel.close()
    }

    // BroadcastChannel 신호가 없는 환경이라도 Refresh 응답의 data.id(2)가 요청 시작 당시 사용자 ID(1)와 다르면 재전송을 차단한다.
    const actorMismatchCalls: string[] = []
    let firstActorMismatchPatch = true

    globalThis.fetch = async (input, init) => {
      const url = String(input)
      actorMismatchCalls.push(`${(init?.method ?? "GET").toUpperCase()} ${url}`)

      if (url === "/api/users/me") {
        return jsonResponse(200, {
          data: { email: "userA@syu.ac.kr", id: 1, universityVerified: true },
          success: true,
        })
      }

      if (url === authApiPaths.refresh) {
        return jsonResponse(200, {
          data: { email: "userB@syu.ac.kr", id: 2, universityVerified: true },
          success: true,
        })
      }

      if (url === "/api/profile?actor-mismatch=1" && firstActorMismatchPatch) {
        firstActorMismatchPatch = false
        return jsonResponse(401, {
          code: authErrorCodes.accessTokenExpired,
          message: "계정 A 토큰 만료",
          success: false,
        })
      }

      return jsonResponse(200, { data: { updated: true }, success: true })
    }

    await apiRequest("/api/users/me")
    await assert.rejects(
      () =>
        apiRequest("/api/profile?actor-mismatch=1", {
          body: { nickname: "계정A작성값" },
          method: "PATCH",
        }),
      (error: unknown) => error instanceof ApiError && error.status === 401
    )
    assert.deepEqual(actorMismatchCalls, [
      "GET /api/users/me",
      "PATCH /api/profile?actor-mismatch=1",
      "POST /api/auth/refresh",
    ])

    // 회원탈퇴(DELETE /api/users/me)는 배타 잠금 내부에서 실시간 쿠키 주체(/api/users/me)를 먼저 대조하므로, 쿠키가 계정 B(2)로 바뀌었거나 만료된 경우 최초 DELETE 전송 자체를 차단한다.
    const withdrawMismatchCalls: string[] = []
    let currentWithdrawMeId = 1
    globalThis.fetch = async (input, init) => {
      const url = String(input)
      const method = (init?.method ?? "GET").toUpperCase()
      withdrawMismatchCalls.push(`${method} ${url}`)

      if (url === "/api/users/me" && method === "GET") {
        return jsonResponse(200, {
          data: {
            email: `user${currentWithdrawMeId}@syu.ac.kr`,
            id: currentWithdrawMeId,
            universityVerified: true,
          },
          success: true,
        })
      }

      return new Response(null, { status: 204 })
    }

    await apiRequest("/api/users/me")
    currentWithdrawMeId = 2
    await assert.rejects(
      () => apiRequest("/api/users/me", { method: "DELETE" }),
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 401 &&
        error.code === authErrorCodes.authRequired
    )
    assert.deepEqual(withdrawMismatchCalls, [
      "GET /api/users/me",
      "GET /api/users/me",
    ])

    // OpenAPI 스키마상 허용되는 필드 생략 Refresh 응답(204, { success: true }, { data: { id: 1 } } 등)도 /api/users/me 보조 조회로 정상 복구·재시도하며, 보조 /api/users/me가 401이어도 session-expired를 오발행하지 않는다.
    await withBrowserRuntime(async () => {
      for (const minimalRefreshRes of [
        () => new Response(null, { status: 204 }),
        () => jsonResponse(200, { success: true }),
        () => jsonResponse(200, { data: { id: 1 } }),
      ]) {
        const minimalCalls: string[] = []
        let refreshedMinimal = false
        globalThis.fetch = async (input, init) => {
          const url = String(input)
          minimalCalls.push(`${(init?.method ?? "GET").toUpperCase()} ${url}`)
          if (url === authApiPaths.refresh) {
            refreshedMinimal = true
            return minimalRefreshRes()
          }
          if (url === "/api/users/me") {
            return jsonResponse(200, {
              data: {
                email: "student@syu.ac.kr",
                id: 1,
                universityVerified: true,
              },
              success: true,
            })
          }
          if (!refreshedMinimal) {
            return jsonResponse(401, {
              code: authErrorCodes.accessTokenExpired,
              message: "만료됨",
              success: false,
            })
          }
          return jsonResponse(200, { data: { ok: true }, success: true })
        }

        const recoveredMinimal = await apiRequest<{ ok: boolean }>(
          "/api/projects/1"
        )
        assert.equal(recoveredMinimal.data?.ok, true)
        assert.equal(minimalCalls.includes("POST /api/auth/refresh"), true)
      }

      // Refresh 자체는 204로 성공했으나 보조 GET /api/users/me가 401을 반환한 경우 session-expired를 오발행하지 않는다.
      const fallbackMeEvents: string[] = []
      const unsubFallbackMe = subscribeAuthSession((event) => {
        fallbackMeEvents.push(
          event.type === "cleared" ? `cleared:${event.reason}` : event.type
        )
      })
      try {
        globalThis.fetch = async (input) => {
          const url = String(input)
          if (url === authApiPaths.refresh) {
            return new Response(null, { status: 204 })
          }
          if (url === "/api/users/me") {
            return jsonResponse(401, {
              code: authErrorCodes.authRequired,
              message: "보조 조회 실패",
              success: false,
            })
          }
          return jsonResponse(401, {
            code: authErrorCodes.accessTokenExpired,
            message: "만료됨",
            success: false,
          })
        }

        await assert.rejects(
          () => apiRequest("/api/projects/1"),
          (error: unknown) => error instanceof ApiError && error.status === 502
        )
        assert.deepEqual(fallbackMeEvents, [])
      } finally {
        unsubFallbackMe()
      }
    })

    // 멀티탭 동시 Refresh 경합: 상대 탭이 먼저 회전시켜 현재 탭 Refresh가 401을 받아도 상대 탭 refresh-succeeded 신호로 복구되어 재시도에 성공한다.
    await withBrowserRuntime(async () => {
      const raceEvents: string[] = []
      const unsubRace = subscribeAuthSession((event) => {
        raceEvents.push(
          event.type === "cleared" ? `cleared:${event.reason}` : event.type
        )
      })
      const peerChannel = new BroadcastChannel("campuspolio:auth-session")
      try {
        const rotationCalls: string[] = []
        let peerRefreshed = false

        globalThis.fetch = async (input, init) => {
          const url = String(input)
          const method = (init?.method ?? "GET").toUpperCase()
          rotationCalls.push(`${method} ${url}`)

          if (url === "/api/users/me" && method === "GET" && !peerRefreshed) {
            return jsonResponse(401, {
              code: authErrorCodes.accessTokenExpired,
              message: "만료됨",
              success: false,
            })
          }

          if (url === authApiPaths.refresh) {
            // 상대 탭이 동시에 refresh-start 후 refresh-succeeded로 토큰을 회전시킨 상황을 재현
            peerChannel.postMessage({
              tabId: "peer-tab-rotation",
              type: "refresh-start",
            })
            await new Promise((resolve) => setTimeout(resolve, 15))
            peerRefreshed = true
            peerChannel.postMessage({
              actorId: 1,
              tabId: "peer-tab-rotation",
              type: "refresh-succeeded",
            })
            await new Promise((resolve) => setTimeout(resolve, 15))
            return jsonResponse(401, {
              code: authErrorCodes.authRequired,
              message: "이미 회전된 Refresh Token",
              success: false,
            })
          }

          return jsonResponse(200, {
            data: { email: "userA@syu.ac.kr", id: 1, universityVerified: true },
            success: true,
          })
        }

        const recoveredMe = await apiRequest<{ id: number }>("/api/users/me")
        assert.equal(recoveredMe.data?.id, 1)
        assert.deepEqual(raceEvents, [])
        assert.deepEqual(rotationCalls, [
          "GET /api/users/me",
          "POST /api/auth/refresh",
          "GET /api/users/me",
        ])
      } finally {
        peerChannel.close()
        unsubRace()
      }
    })

    // 3개 이상 탭 경합: 탭 A가 503 일시 오류로 실패하더라도 탭 B의 진행 중 Refresh가 성공하면 현재 탭은 탭 B 결과를 기다려 정상 복구한다.
    await withBrowserRuntime(async () => {
      const multiPeerEvents: string[] = []
      const unsubMultiPeer = subscribeAuthSession((event) => {
        multiPeerEvents.push(
          event.type === "cleared" ? `cleared:${event.reason}` : event.type
        )
      })
      const peerChannel = new BroadcastChannel("campuspolio:auth-session")
      try {
        const multiPeerCalls: string[] = []
        let peerBRefreshed = false

        globalThis.fetch = async (input, init) => {
          const url = String(input)
          const method = (init?.method ?? "GET").toUpperCase()
          multiPeerCalls.push(`${method} ${url}`)

          if (url === "/api/users/me" && method === "GET" && !peerBRefreshed) {
            return jsonResponse(401, {
              code: authErrorCodes.accessTokenExpired,
              message: "만료됨",
              success: false,
            })
          }

          if (url === authApiPaths.refresh) {
            peerChannel.postMessage({
              tabId: "peer-tab-a",
              type: "refresh-start",
            })
            peerChannel.postMessage({
              tabId: "peer-tab-b",
              type: "refresh-start",
            })
            await new Promise((resolve) => setTimeout(resolve, 15))
            // 탭 A가 먼저 503으로 실패
            peerChannel.postMessage({
              status: 503,
              tabId: "peer-tab-a",
              type: "refresh-failed",
            })
            // 탭 B는 잠시 뒤 성공적으로 회전 완료
            setTimeout(() => {
              peerBRefreshed = true
              peerChannel.postMessage({
                actorId: 1,
                tabId: "peer-tab-b",
                type: "refresh-succeeded",
              })
            }, 35)
            return jsonResponse(401, {
              code: authErrorCodes.authRequired,
              message: "탭 B가 회전시킨 구 토큰",
              success: false,
            })
          }

          return jsonResponse(200, {
            data: { email: "userA@syu.ac.kr", id: 1, universityVerified: true },
            success: true,
          })
        }

        const recoveredMe = await apiRequest<{ id: number }>("/api/users/me")
        assert.equal(recoveredMe.data?.id, 1)
        assert.deepEqual(multiPeerEvents, [])
        assert.deepEqual(multiPeerCalls, [
          "GET /api/users/me",
          "POST /api/auth/refresh",
          "GET /api/users/me",
        ])
      } finally {
        peerChannel.close()
        unsubMultiPeer()
      }
    })

    // BroadcastChannel 신호가 전혀 없거나 지연되더라도, Refresh 완료 직후 상대 탭이 쿠키를 계정 B(2)로 바꾼 경우 재시도 직전 /api/users/me 검증으로 쓰기 재전송을 차단한다.
    await withBrowserRuntime(async () => {
      const silentSwitchCalls: string[] = []
      let cookieSwitchedAfterRefresh = false
      let firstSilentPatch = true

      globalThis.fetch = async (input, init) => {
        const url = String(input)
        const method = (init?.method ?? "GET").toUpperCase()
        silentSwitchCalls.push(`${method} ${url}`)

        if (url === "/api/users/me" && method === "GET") {
          return jsonResponse(200, {
            data: {
              email: cookieSwitchedAfterRefresh
                ? "userB@syu.ac.kr"
                : "userA@syu.ac.kr",
              id: cookieSwitchedAfterRefresh ? 2 : 1,
              universityVerified: true,
            },
            success: true,
          })
        }

        if (url === authApiPaths.refresh) {
          // Refresh 자체는 계정 A(1)로 성공했으나 직후 재시도 전 다른 탭이 쿠키를 계정 B(2)로 교체한 상황
          cookieSwitchedAfterRefresh = true
          return jsonResponse(200, {
            data: { email: "userA@syu.ac.kr", id: 1, universityVerified: true },
            success: true,
          })
        }

        if (url === "/api/profile?silent-cookie-switch=1" && firstSilentPatch) {
          firstSilentPatch = false
          return jsonResponse(401, {
            code: authErrorCodes.accessTokenExpired,
            message: "계정 A 만료",
            success: false,
          })
        }

        return jsonResponse(200, { data: { updated: true }, success: true })
      }

      await apiRequest("/api/users/me")
      await assert.rejects(
        () =>
          apiRequest("/api/profile?silent-cookie-switch=1", {
            body: { nickname: "계정A작성값" },
            method: "PATCH",
          }),
        (error: unknown) => error instanceof ApiError && error.status === 401
      )
      assert.deepEqual(silentSwitchCalls, [
        "GET /api/users/me",
        "PATCH /api/profile?silent-cookie-switch=1",
        "POST /api/auth/refresh",
        "GET /api/users/me",
      ])

      // 에디터 등 초기 소유자 ID가 고정된 화면에서 verifyActiveBrowserSessionActor(1) 호출 시 현재 쿠키가 계정 B(2)면 즉시 401로 차단한다.
      await assert.rejects(
        () => verifyActiveBrowserSessionActor(1),
        (error: unknown) =>
          error instanceof ApiError &&
          error.status === 401 &&
          error.code === authErrorCodes.authRequired
      )

      // runWithVerifiedBrowserSessionActor는 /api/users/me 확인부터 후속 쓰기 완료까지 공유 잠금을 유지하여 도중 로그인(배타 잠금)이 끼어들지 못하게 직렬화한다.
      const lockOrder: string[] = []
      let releaseDraftCreate!: () => void

      globalThis.fetch = async (input, init) => {
        const url = String(input)
        const method = (init?.method ?? "GET").toUpperCase()
        lockOrder.push(`start:${method} ${url}`)

        if (url === "/api/users/me" && method === "GET") {
          lockOrder.push("end:GET /api/users/me")
          return jsonResponse(200, {
            data: { email: "userB@syu.ac.kr", id: 2, universityVerified: true },
            success: true,
          })
        }

        if (url === "/api/projects" && method === "POST") {
          await new Promise<void>((resolve) => {
            releaseDraftCreate = resolve
          })
          lockOrder.push("end:POST /api/projects")
          return jsonResponse(200, {
            data: { projectId: 777 },
            success: true,
          })
        }

        if (url === authApiPaths.login && method === "POST") {
          lockOrder.push("end:POST /api/auth/login")
          return jsonResponse(200, {
            data: { email: "userC@syu.ac.kr", id: 3, universityVerified: true },
            success: true,
          })
        }

        return jsonResponse(200, { data: { ok: true }, success: true })
      }

      const verifiedWriteTask = runWithVerifiedBrowserSessionActor(
        2,
        async () => {
          return apiRequest<{ projectId: number }>("/api/projects", {
            body: { description: "", title: "계정B초안" },
            method: "POST",
          })
        }
      )

      await new Promise((resolve) => setTimeout(resolve, 20))
      assert.deepEqual(lockOrder, [
        "start:GET /api/users/me",
        "end:GET /api/users/me",
        "start:POST /api/projects",
      ])

      // 다른 컨텍스트의 로그인이 동시에 시작되어도 공유 잠금이 끝날 때까지 POST /api/auth/login fetch 자체는 실행되지 않는다.
      const concurrentLoginTask = apiRequest(authApiPaths.login, {
        body: { idToken: "user-c-token" },
        method: "POST",
      })
      await new Promise((resolve) => setTimeout(resolve, 20))
      assert.equal(
        lockOrder.includes("start:POST /api/auth/login"),
        false,
        "공유 잠금으로 보호되는 쓰기가 완료되기 전에는 배타 잠금 로그인 fetch가 실행되지 않아야 합니다."
      )

      releaseDraftCreate()
      const [writeOut, loginOut] = await Promise.all([
        verifiedWriteTask,
        concurrentLoginTask,
      ])
      assert.equal(writeOut.data?.projectId, 777)
      assert.equal(loginOut.success, true)
      assert.deepEqual(lockOrder, [
        "start:GET /api/users/me",
        "end:GET /api/users/me",
        "start:POST /api/projects",
        "end:POST /api/projects",
        "start:POST /api/auth/login",
        "end:POST /api/auth/login",
      ])

      // Web Locks 미지원 환경에서는 잠금 없는 소유자 검증·쓰기 전송 및 쓰기 자동 Refresh 재시도를 모두 401로 차단한다(읽기 요청만 허용).
      const originalLocksDescriptor = Object.getOwnPropertyDescriptor(
        Object.getPrototypeOf(navigator),
        "locks"
      ) ?? Object.getOwnPropertyDescriptor(navigator, "locks")
      Object.defineProperty(navigator, "locks", {
        configurable: true,
        value: undefined,
      })
      try {
        const noLocksCalls: string[] = []
        globalThis.fetch = async (input, init) => {
          const url = String(input)
          const method = (init?.method ?? "GET").toUpperCase()
          noLocksCalls.push(`${method} ${url}`)
          if (url === "/api/projects/first-write") {
            return jsonResponse(200, { data: { saved: true }, success: true })
          }
          return jsonResponse(401, {
            code: authErrorCodes.accessTokenExpired,
            message: "만료됨",
            success: false,
          })
        }

        await assert.rejects(
          () =>
            runWithVerifiedBrowserSessionActor(3, () =>
              apiRequest<{ saved: boolean }>("/api/projects/first-write", {
                body: { title: "잠금없는첫쓰기차단" },
                method: "POST",
              })
            ),
          (error: unknown) =>
            error instanceof ApiError &&
            error.status === 401 &&
            error.code === authErrorCodes.authRequired
        )
        assert.deepEqual(noLocksCalls, [])

        await assert.rejects(
          () =>
            apiRequest("/api/profile?no-web-locks=1", {
              body: { nickname: "잠금미지원" },
              method: "PATCH",
            }),
          (error: unknown) => error instanceof ApiError && error.status === 401
        )
        await assert.rejects(
          () => apiRequest("/api/users/me", { method: "DELETE" }),
          (error: unknown) =>
            error instanceof ApiError &&
            error.status === 401 &&
            error.code === authErrorCodes.authRequired
        )
        assert.deepEqual(noLocksCalls, ["PATCH /api/profile?no-web-locks=1"])
      } finally {
        if (originalLocksDescriptor) {
          Object.defineProperty(navigator, "locks", originalLocksDescriptor)
        } else {
          Reflect.deleteProperty(navigator, "locks")
        }
      }

      // 보호 화면 소유자(registerMountedScreenOwner)가 등록된 상태에서는 첫 쓰기 요청도 전송 전에 /api/users/me를 검증해 타 계정 쿠키로의 저장을 원천 차단한다.
      await withBrowserRuntime(async () => {
        const unregisterOwner = registerMountedScreenOwner(1)
        const ownerGuardCalls: string[] = []
        try {
          globalThis.fetch = async (input, init) => {
            const url = String(input)
            const method = (init?.method ?? "GET").toUpperCase()
            ownerGuardCalls.push(`${method} ${url}`)
            if (url === "/api/users/me") {
              return jsonResponse(200, {
                data: {
                  email: "userB@syu.ac.kr",
                  id: 2,
                  universityVerified: true,
                },
                success: true,
              })
            }
            return jsonResponse(200, { data: { saved: true }, success: true })
          }

          await assert.rejects(
            () =>
              apiRequest("/api/profile", {
                body: { nickname: "계정A프로필초안" },
                method: "PATCH",
              }),
            (error: unknown) =>
              error instanceof ApiError &&
              error.status === 401 &&
              error.code === authErrorCodes.authRequired
          )
          assert.deepEqual(ownerGuardCalls, ["GET /api/users/me"])
        } finally {
          unregisterOwner()
        }
      })

      // 연속 수명주기 요청(선행 로그인 성공 직후 후행 로그아웃 500 실패)에서도 선행 로그인의 authenticated 이벤트가 누락되지 않고, 로그인 대기 중 발생한 401은 Refresh를 중복 실행하지 않는다.
      await withBrowserRuntime(async () => {
        const lifecycleEvents: string[] = []
        const unsubLifecycle = subscribeAuthSession((event) => {
          lifecycleEvents.push(
            event.type === "cleared"
              ? `cleared:${event.reason}`
              : `${event.type}:${event.actorId ?? "none"}`
          )
        })
        try {
          const queuedCalls: string[] = []
          let releaseLogin!: () => void

          globalThis.fetch = async (input, init) => {
            const url = String(input)
            const method = (init?.method ?? "GET").toUpperCase()
            queuedCalls.push(`${method} ${url}`)

            if (url === authApiPaths.login) {
              await new Promise<void>((resolve) => {
                releaseLogin = resolve
              })
              return jsonResponse(200, {
                data: {
                  email: "userB@syu.ac.kr",
                  id: 2,
                  universityVerified: true,
                },
                success: true,
              })
            }

            if (url === authApiPaths.logout) {
              return jsonResponse(500, {
                message: "일시적 서버 오류",
                success: false,
              })
            }

            if (url === "/api/projects/during-login") {
              return jsonResponse(401, {
                code: authErrorCodes.accessTokenExpired,
                message: "이전 토큰 만료",
                success: false,
              })
            }

            return jsonResponse(200, { data: { ok: true }, success: true })
          }

          const loginTask = apiRequest(authApiPaths.login, {
            body: { idToken: "token-b" },
            method: "POST",
          })
          await new Promise((resolve) => setTimeout(resolve, 15))

          // 로그인 응답 대기 중 발생한 만료 요청과 뒤이은 실패할 로그아웃 요청
          const expiredDuringLoginTask = apiRequest(
            "/api/projects/during-login"
          )
          const failingLogoutTask = apiRequest(authApiPaths.logout, {
            method: "POST",
          })
          await new Promise((resolve) => setTimeout(resolve, 15))

          releaseLogin()
          await loginTask
          await assert.rejects(() => expiredDuringLoginTask)
          await assert.rejects(() => failingLogoutTask)

          assert.deepEqual(lifecycleEvents, ["authenticated:2"])
          assert.equal(
            queuedCalls.includes("POST /api/auth/refresh"),
            false,
            "로그인 배타 잠금 진행 중 들어온 401은 Refresh 네트워크 요청을 전송하지 않아야 합니다."
          )
        } finally {
          unsubLifecycle()
        }
      })

      // 선행 탭이 Refresh 배타 잠금을 점유해 쿠키를 이미 갱신했고 BroadcastChannel 신호가 없더라도, 후행 탭은 잠금 해제 후 /api/users/me 확인으로 중복 POST /api/auth/refresh를 생략한다.
      await withBrowserRuntime(async () => {
        const contendedCalls: string[] = []
        let cookieAlreadyRefreshedByPeer = false
        let releasePeerRefreshLock!: () => void
        let markPeerLockHeld!: () => void
        const peerLockHeld = new Promise<void>((resolve) => {
          markPeerLockHeld = resolve
        })

        const peerLockTask = navigator.locks.request(
          "campuspolio:auth-refresh-lock",
          { mode: "exclusive" },
          () => {
            markPeerLockHeld()
            return new Promise<void>((resolve) => {
              releasePeerRefreshLock = resolve
            })
          }
        )
        await peerLockHeld

        globalThis.fetch = async (input, init) => {
          const url = String(input)
          const method = (init?.method ?? "GET").toUpperCase()
          contendedCalls.push(`${method} ${url}`)

          if (url === "/api/projects/contended" && !cookieAlreadyRefreshedByPeer) {
            return jsonResponse(401, {
              code: authErrorCodes.accessTokenExpired,
              message: "만료됨",
              success: false,
            })
          }

          if (url === "/api/users/me" && method === "GET") {
            return jsonResponse(200, {
              data: { email: "userA@syu.ac.kr", id: 1, universityVerified: true },
              success: true,
            })
          }

          return jsonResponse(200, { data: { recovered: true }, success: true })
        }

        const pendingContendedReq = apiRequest<{ recovered: boolean }>(
          "/api/projects/contended"
        )
        await new Promise((resolve) => setTimeout(resolve, 15))
        cookieAlreadyRefreshedByPeer = true
        releasePeerRefreshLock()
        await peerLockTask

        const contendedOut = await pendingContendedReq
        assert.equal(contendedOut.data?.recovered, true)
        assert.deepEqual(contendedCalls, [
          "GET /api/projects/contended",
          "GET /api/users/me",
          "GET /api/projects/contended",
        ])

        // 반대로 Refresh 잠금 경합 해제 후 확인용 /api/users/me가 AUTH_REQUIRED(401)를 반환하더라도 Refresh Token 확인 전에는 session-expired를 발행하지 않고 POST /api/auth/refresh로 정상 복구한다.
        const contendedAuthReqEvents: string[] = []
        const unsubContendedEvents = subscribeAuthSession((event) => {
          contendedAuthReqEvents.push(
            event.type === "cleared" ? `cleared:${event.reason}` : event.type
          )
        })
        try {
          let releaseSecondPeerLock!: () => void
          let markSecondPeerHeld!: () => void
          const secondPeerHeld = new Promise<void>((resolve) => {
            markSecondPeerHeld = resolve
          })
          const secondPeerTask = navigator.locks.request(
            "campuspolio:auth-refresh-lock",
            { mode: "exclusive" },
            () => {
              markSecondPeerHeld()
              return new Promise<void>((resolve) => {
                releaseSecondPeerLock = resolve
              })
            }
          )
          await secondPeerHeld

          const authReqProbeCalls: string[] = []
          let refreshedAfterProbe = false
          globalThis.fetch = async (input, init) => {
            const url = String(input)
            const method = (init?.method ?? "GET").toUpperCase()
            authReqProbeCalls.push(`${method} ${url}`)

            if (url === "/api/projects/probe-auth-req" && !refreshedAfterProbe) {
              return jsonResponse(401, {
                code: authErrorCodes.accessTokenExpired,
                message: "만료됨",
                success: false,
              })
            }

            if (url === "/api/users/me" && !refreshedAfterProbe) {
              return jsonResponse(401, {
                code: authErrorCodes.authRequired,
                message: "Access Token 쿠키 만료 삭제됨",
                success: false,
              })
            }

            if (url === authApiPaths.refresh) {
              refreshedAfterProbe = true
              return jsonResponse(200, {
                data: {
                  email: "userA@syu.ac.kr",
                  id: 1,
                  universityVerified: true,
                },
                success: true,
              })
            }

            return jsonResponse(200, { data: { ok: true }, success: true })
          }

          const probeRecoveryTask = apiRequest<{ ok: boolean }>(
            "/api/projects/probe-auth-req"
          )
          await new Promise((resolve) => setTimeout(resolve, 15))
          releaseSecondPeerLock()
          await secondPeerTask

          const probeOut = await probeRecoveryTask
          assert.equal(probeOut.data?.ok, true)
          assert.deepEqual(contendedAuthReqEvents, [])
          assert.deepEqual(authReqProbeCalls, [
            "GET /api/projects/probe-auth-req",
            "GET /api/users/me",
            "POST /api/auth/refresh",
            "GET /api/projects/probe-auth-req",
          ])
        } finally {
          unsubContendedEvents()
        }

        // 계정 A(1) 화면에서 요청한 회원탈퇴가 배타 잠금 대기 중일 때 화면이 언마운트되고 계정 B(2) 로그인이 먼저 완료되면, 대기 중이던 탈퇴 요청은 호출 시점 소유자(1)와 불일치하여 B 계정에 절대 전송되지 않는다.
        const unregisterAccountA = registerMountedScreenOwner(1)
        const queuedWithdrawCalls: string[] = []
        let releaseBlockingLogin!: () => void
        let currentServerUserId = 1

        globalThis.fetch = async (input, init) => {
          const url = String(input)
          const method = (init?.method ?? "GET").toUpperCase()
          queuedWithdrawCalls.push(`${method} ${url}`)

          if (url === authApiPaths.login) {
            await new Promise<void>((resolve) => {
              releaseBlockingLogin = resolve
            })
            currentServerUserId = 2
            return jsonResponse(200, {
              data: { email: "userB@syu.ac.kr", id: 2, universityVerified: true },
              success: true,
            })
          }

          if (url === "/api/users/me" && method === "GET") {
            return jsonResponse(200, {
              data: {
                email: `user${currentServerUserId}@syu.ac.kr`,
                id: currentServerUserId,
                universityVerified: true,
              },
              success: true,
            })
          }

          return new Response(null, { status: 204 })
        }

        const loginBlockingTask = apiRequest(authApiPaths.login, {
          body: { idToken: "token-b" },
          method: "POST",
        })
        await new Promise((resolve) => setTimeout(resolve, 15))

        // 계정 A 화면에서 탈퇴 클릭 -> 배타 잠금 대기열 진입 직후 계정 A 화면 언마운트
        const queuedWithdrawFromA = apiRequest("/api/users/me", {
          method: "DELETE",
        })
        unregisterAccountA()

        releaseBlockingLogin()
        await loginBlockingTask

        await assert.rejects(
          () => queuedWithdrawFromA,
          (error: unknown) =>
            error instanceof ApiError &&
            error.status === 401 &&
            error.code === authErrorCodes.authRequired
        )
        assert.equal(
          queuedWithdrawCalls.includes("DELETE /api/users/me"),
          false,
          "계정 A에서 대기열에 들어간 탈퇴 요청이 계정 B 로그인 후 실행되어서는 안 됩니다."
        )

        // 계정 B 로그인 이후 도착한 상대 탭의 지연 refresh-succeeded(계정 A) 메시지는 무시되며, 진행 중이던 구 세대 GET /api/users/me 응답도 새 세대 값으로 재조회되어 반환된다.
        const staleEvents: string[] = []
        const unsubStale = subscribeAuthSession((event) => {
          staleEvents.push(
            event.type === "cleared"
              ? `cleared:${event.reason}`
              : `${event.type}:${event.actorId ?? "none"}`
          )
        })
        const stalePeerChannel = new BroadcastChannel("campuspolio:auth-session")
        try {
          let releaseOldMeQuery!: () => void
          let meCallIndex = 0

          globalThis.fetch = async (input) => {
            const url = String(input)
            if (url === "/api/users/me") {
              meCallIndex += 1
              if (meCallIndex === 1) {
                await new Promise<void>((resolve) => {
                  releaseOldMeQuery = resolve
                })
                return jsonResponse(200, {
                  data: {
                    email: "userA@syu.ac.kr",
                    id: 1,
                    universityVerified: true,
                  },
                  success: true,
                })
              }
              return jsonResponse(200, {
                data: {
                  email: "userB@syu.ac.kr",
                  id: 2,
                  universityVerified: false,
                },
                success: true,
              })
            }

            if (url === authApiPaths.login) {
              return jsonResponse(200, {
                data: {
                  email: "userB@syu.ac.kr",
                  id: 2,
                  universityVerified: false,
                },
                success: true,
              })
            }

            return jsonResponse(200, { data: { ok: true }, success: true })
          }

          stalePeerChannel.postMessage({
            tabId: "stale-peer-tab",
            type: "refresh-start",
          })
          await new Promise((resolve) => setTimeout(resolve, 15))

          const inFlightOldMe = apiRequest<{
            email: string
            id: number
            universityVerified: boolean
          }>("/api/users/me")
          await new Promise((resolve) => setTimeout(resolve, 15))

          // 계정 B로 로그인 발생 -> 구 세대 refresh 추적기 폐기 및 세대 변경
          await apiRequest(authApiPaths.login, {
            body: { idToken: "token-b-fresh" },
            method: "POST",
          })
          staleEvents.length = 0

          // 뒤늦게 도착한 계정 A의 refresh-succeeded 신호는 현재 세대가 아니므로 무시된다.
          stalePeerChannel.postMessage({
            actorId: 1,
            tabId: "stale-peer-tab",
            type: "refresh-succeeded",
          })
          await new Promise((resolve) => setTimeout(resolve, 20))
          assert.deepEqual(staleEvents, [])

          // 구 세대에서 출발했던 /api/users/me는 3번째 요청을 보내거나 타 계정 데이터를 섞어 반환하지 않고 409 예외로 안전하게 폐기된다.
          releaseOldMeQuery()
          await assert.rejects(
            () => inFlightOldMe,
            (error: unknown) =>
              error instanceof ApiError && error.status === 409
          )
          assert.equal(meCallIndex, 1)
        } finally {
          stalePeerChannel.close()
          unsubStale()
        }

        // 안전 정수 범위를 초과한 소유자 ID(9007199254740992)가 전달되거나 학교 이메일 인증 ?userId=1 요청과 현재 쿠키 사용자(2)가 다르면 fail-closed(401)로 즉시 차단한다.
        const unsafeGuardCalls: string[] = []
        globalThis.fetch = async (input, init) => {
          const url = String(input)
          const method = (init?.method ?? "GET").toUpperCase()
          unsafeGuardCalls.push(`${method} ${url}`)
          if (url === "/api/users/me") {
            return jsonResponse(200, {
              data: { email: "userB@syu.ac.kr", id: 2, universityVerified: false },
              success: true,
            })
          }
          return jsonResponse(200, { data: { ok: true }, success: true })
        }

        await assert.rejects(
          () =>
            runWithVerifiedBrowserSessionActor(9007199254740992, () =>
              apiRequest("/api/projects", {
                body: { description: "", title: "비안전ID차단" },
                method: "POST",
              })
            ),
          (error: unknown) => error instanceof ApiError && error.status === 401
        )
        assert.deepEqual(unsafeGuardCalls, [])

        const unregisterUnsafe = registerMountedScreenOwner(9007199254740992)
        try {
          await assert.rejects(
            () =>
              apiRequest("/api/profile", {
                body: { nickname: "비안전ID프로필차단" },
                method: "PATCH",
              }),
            (error: unknown) => error instanceof ApiError && error.status === 401
          )
        } finally {
          unregisterUnsafe()
        }
        assert.deepEqual(unsafeGuardCalls, [])

        // 학교 이메일 발송(?userId=1) 요청 시 현재 쿠키 세션이 계정 B(2)면 전송 전에 401로 차단된다.
        await assert.rejects(
          () =>
            apiRequest("/api/auth/email/send?userId=1", {
              body: { email: "userA@syu.ac.kr" },
              method: "POST",
            }),
          (error: unknown) => error instanceof ApiError && error.status === 401
        )
        assert.equal(
          unsafeGuardCalls.some((entry: string) =>
            entry.startsWith("POST /api/auth/email/")
          ),
          false
        )
      })
    })
  })
})

test("10단계 로그아웃·SSR 격리·Mock 호환: SSR에서는 전역 상태 공유나 자동 Refresh가 절대 실행되지 않고, Mock에서도 세션 회전이 동작한다", async () => {
  // 10-A. SSR 런타임(typeof window === "undefined") 다중 요청 격리 확인
  assert.equal(typeof (globalThis as { window?: unknown }).window, "undefined")

  const originalFetch = globalThis.fetch
  const ssrCalls: string[] = []
  const ssrEvents: string[] = []
  const ssrUnsubscribe = subscribeAuthSession((event) => {
    ssrEvents.push(event.type)
  })

  try {
    globalThis.fetch = async (input, init) => {
      const headers = new Headers(init?.headers)
      ssrCalls.push(
        `${(init?.method ?? "GET").toUpperCase()} ${String(input)} [${headers.get("cookie") ?? "none"}]`
      )
      return jsonResponse(401, {
        code: authErrorCodes.accessTokenExpired,
        message: "SSR 만료 토큰",
        success: false,
      })
    }

    const [userA, userB] = await Promise.allSettled([
      apiRequest("/api/users/me", {
        headers: { cookie: "accessToken=ssr-user-a" },
      }),
      apiRequest("/api/users/me", {
        headers: { cookie: "accessToken=ssr-user-b" },
      }),
    ])

    assert.equal(userA.status, "rejected")
    assert.equal(userB.status, "rejected")
    assert.deepEqual(ssrCalls, [
      "GET /api/users/me [accessToken=ssr-user-a]",
      "GET /api/users/me [accessToken=ssr-user-b]",
    ])
    assert.deepEqual(ssrEvents, [])
  } finally {
    ssrUnsubscribe()
    globalThis.fetch = originalFetch
  }

  // 10-B. 격리 하위 프로세스에서 NEXT_PUBLIC_USE_MOCK_API=true 동작(로그인·Refresh 회전·mock-expired 자동 갱신·로그아웃 후 Refresh 401) 검증
  const inlineMockScript = `
    import assert from "node:assert/strict";
    import { existsSync, statSync } from "node:fs";
    import { registerHooks } from "node:module";
    import { dirname, resolve } from "node:path";
    import { fileURLToPath, pathToFileURL } from "node:url";

    const srcRoot = ${JSON.stringify(srcRoot)};

    function resolveTs(base) {
      for (const c of [base, base + ".ts", base + ".tsx", resolve(base, "index.ts"), resolve(base, "index.tsx")]) {
        if (existsSync(c) && statSync(c).isFile()) return pathToFileURL(c).href;
      }
    }

    registerHooks({
      resolve(spec, ctx, next) {
        if (spec.startsWith("@/")) {
          const hit = resolveTs(resolve(srcRoot, spec.slice(2)));
          if (hit) return { shortCircuit: true, url: hit };
        }
        if ((spec.startsWith("./") || spec.startsWith("../")) && ctx.parentURL?.startsWith("file:")) {
          const hit = resolveTs(resolve(dirname(fileURLToPath(ctx.parentURL)), spec));
          if (hit) return { shortCircuit: true, url: hit };
        }
        return next(spec, ctx);
      },
    });

    const { apiRequest, ApiError, subscribeAuthSession } = await import(${JSON.stringify(pathToFileURL(resolve(srcRoot, "shared/api/index.ts")).href)});
    const { authApiPaths } = await import(${JSON.stringify(pathToFileURL(resolve(srcRoot, "shared/config/index.ts")).href)});

    let cookieJar = "";
    globalThis.window = {};
    globalThis.document = {
      get cookie() {
        return cookieJar;
      },
      set cookie(raw) {
        cookieJar = raw.startsWith("accessToken=;") ? "" : raw.split(";")[0];
      },
    };

    const events = [];
    const unsubscribe = subscribeAuthSession((event) => {
      events.push(event.type === "cleared" ? "cleared:" + event.reason : event.type);
    });

    // 1. Mock 로그인 -> 고유 세션 토큰 발급
    await apiRequest(authApiPaths.login, { method: "POST", body: { idToken: "mock-google" } });
    const loginCookie = cookieJar;
    assert.equal(loginCookie.startsWith("accessToken=mock-sess-"), true);
    assert.deepEqual(events, ["authenticated"]);

    // 2. Mock Refresh 호출 -> 이전 토큰 회전(폐기) 및 새 세션 토큰 발급
    const refreshRes = await apiRequest(authApiPaths.refresh, { method: "POST" });
    assert.equal(refreshRes.success, true);
    const rotatedCookie = cookieJar;
    assert.notEqual(rotatedCookie, loginCookie);
    await assert.rejects(
      () => apiRequest("/api/users/me", { headers: { cookie: loginCookie } }),
      (err) => err instanceof ApiError && err.status === 401 && err.code === "UNAUTHORIZED"
    );

    // 3. mock-expired 쿠키 상태에서 보호 API 호출 시 자동 Refresh + 1회 재시도 성공
    cookieJar = "accessToken=mock-expired";
    const autoRecoveredMe = await apiRequest("/api/users/me");
    assert.equal(autoRecoveredMe.success, true);
    assert.equal(autoRecoveredMe.data.id, 1);
    assert.equal(cookieJar.startsWith("accessToken=mock-sess-"), true);

    // 3-B. 대학 인증이 강제된 픽스처(mock-other)로 Refresh 회전 시 새 토큰에서도 universityVerified: true가 보존된다.
    cookieJar = "accessToken=mock-other";
    const otherRefresh = await apiRequest(authApiPaths.refresh, { method: "POST" });
    assert.equal(otherRefresh.data.id, 2);
    assert.equal(otherRefresh.data.universityVerified, true);
    assert.equal(cookieJar.startsWith("accessToken=mock-sess-"), true);
    const otherMeAfterRotate = await apiRequest("/api/users/me");
    assert.equal(otherMeAfterRotate.data.id, 2);
    assert.equal(otherMeAfterRotate.data.universityVerified, true);

    // 4. 로그아웃 -> 쿠키 삭제 + cleared:logged-out 이벤트 + 이후 Refresh 호출 시 401 AUTH_REQUIRED
    events.length = 0;
    await apiRequest(authApiPaths.logout, { method: "POST" });
    assert.equal(cookieJar, "");
    assert.deepEqual(events, ["cleared:logged-out"]);

    await assert.rejects(
      () => apiRequest(authApiPaths.refresh, { method: "POST" }),
      (err) => err instanceof ApiError && err.status === 401 && err.code === "AUTH_REQUIRED"
    );

    // 5. 사전 취소된 AbortSignal로 호출된 Mock Refresh는 쿠키를 변경하지 않고 즉시 중단된다.
    cookieJar = "accessToken=mock-expired";
    const abortedMockController = new AbortController();
    abortedMockController.abort();
    await assert.rejects(
      () => apiRequest(authApiPaths.refresh, { method: "POST", signal: abortedMockController.signal }),
      (err) => err instanceof Error && err.name === "AbortError"
    );
    assert.equal(cookieJar, "accessToken=mock-expired");

    unsubscribe();
  `

  const mockResult = spawnSync(
    process.execPath,
    ["--input-type=module", "--eval", inlineMockScript],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        NEXT_PUBLIC_MOCK_AUTH_STATE: "unverified",
        NEXT_PUBLIC_USE_MOCK_API: "true",
      },
      timeout: 15000,
      windowsHide: true,
    }
  )

  assert.equal(
    mockResult.status,
    0,
    mockResult.stderr || mockResult.error?.message
  )
})
