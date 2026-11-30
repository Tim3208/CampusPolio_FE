import assert from "node:assert/strict"
import { existsSync, statSync } from "node:fs"
import * as nodeModule from "node:module"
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

type RegisterHooksFn = (hooks: {
  resolve: (
    specifier: string,
    context: ResolveHookContext,
    nextResolve: NextResolveFn
  ) => ResolveHookResult
}) => void

const registerModuleHooks = (
  nodeModule as unknown as { registerHooks: RegisterHooksFn }
).registerHooks

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const srcRoot = resolve(repoRoot, "src")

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
  /** 테스트 환경에서 `@/*` 별칭과 상대 TS 경로를 해석한다. */
  resolve(specifier, context, nextResolve) {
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
})

const { ApiError, isNetworkFetchError, resolveServerQueryError } = await import(
  pathToFileURL(resolve(srcRoot, "shared/api/index.ts")).href
)

test("연결 거부(TypeError fetch failed + ECONNREFUSED)는 기술 문구 대신 네트워크 안내를 반환한다", () => {
  const cause = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:8080"), {
    code: "ECONNREFUSED",
  })
  const fetchError = new TypeError("fetch failed", { cause })

  assert.equal(isNetworkFetchError(fetchError), true)

  const resolved = resolveServerQueryError(fetchError, {
    fallbackMessage: "일시적인 오류로 프로젝트를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.",
    networkMessage: "네트워크 상태를 확인하고 잠시 후 다시 시도해 주세요.",
  })

  assert.equal(resolved.kind, "network")
  assert.equal(
    resolved.message,
    "네트워크 상태를 확인하고 잠시 후 다시 시도해 주세요."
  )
  assert.doesNotMatch(resolved.message, /fetch failed|ECONNREFUSED/i)
})

test("AggregateError 내부의 ECONNREFUSED 및 AbortError/TimeoutError도 네트워크 오류로 분류한다", () => {
  const aggregateCause = new AggregateError(
    [Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" })],
    ""
  )
  const wrapped = new TypeError("fetch failed", { cause: aggregateCause })
  const timeoutError = Object.assign(new Error("The operation was aborted"), {
    name: "TimeoutError",
  })

  assert.equal(isNetworkFetchError(wrapped), true)
  assert.equal(isNetworkFetchError(timeoutError), true)
  assert.equal(resolveServerQueryError(timeoutError).kind, "network")
})

test("일반 런타임 TypeError나 내부 기술 Error는 네트워크 오류가 아닌 일반 조회 오류 안내로 변환한다", () => {
  const runtimeBug = new TypeError(
    "Cannot read properties of undefined (reading 'title')"
  )
  const rawError = new Error("Unexpected token < in JSON at position 0")

  assert.equal(isNetworkFetchError(runtimeBug), false)
  assert.equal(isNetworkFetchError(rawError), false)

  const resolvedBug = resolveServerQueryError(runtimeBug, {
    fallbackMessage: "일시적인 오류로 프로젝트를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.",
  })
  const resolvedRaw = resolveServerQueryError(rawError, {
    fallbackMessage: "일시적인 오류로 프로젝트를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.",
  })

  assert.equal(resolvedBug.kind, "general")
  assert.equal(
    resolvedBug.message,
    "일시적인 오류로 프로젝트를 불러오지 못했어요. 잠시 후 다시 시도해 주세요."
  )
  assert.equal(resolvedRaw.kind, "general")
  assert.doesNotMatch(resolvedRaw.message, /Unexpected token/i)
})

test("ApiError 401/403/500은 각각 인증·권한·일반 오류 안내로 변환하고 원시 영문 메시지를 노출하지 않는다", () => {
  const unauthorized = new ApiError("Unauthorized raw message", 401)
  const forbidden = new ApiError("Forbidden raw message", 403)
  const serverError = new ApiError("Internal Server Error", 500)

  assert.equal(isNetworkFetchError(serverError), false)

  const resolved401 = resolveServerQueryError(unauthorized, {
    unauthorizedMessage: "로그인이 필요합니다.",
  })
  const resolved403 = resolveServerQueryError(forbidden, {
    forbiddenMessage: "이 프로젝트에 접근할 권한이 없어요.",
  })
  const resolved500 = resolveServerQueryError(serverError, {
    fallbackMessage: "일시적인 오류로 프로젝트를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.",
  })

  assert.deepEqual(resolved401, {
    kind: "unauthorized",
    message: "로그인이 필요합니다.",
  })
  assert.deepEqual(resolved403, {
    kind: "forbidden",
    message: "이 프로젝트에 접근할 권한이 없어요.",
  })
  assert.deepEqual(resolved500, {
    kind: "general",
    message: "일시적인 오류로 프로젝트를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.",
  })
})

test("순환 참조 cause와 비-Error 예외도 안전하게 처리하고 원시 문자열을 노출하지 않는다", () => {
  const circular: { cause?: unknown } = {}
  circular.cause = circular

  assert.equal(isNetworkFetchError(circular), false)
  assert.equal(isNetworkFetchError("fetch failed raw string"), false)
  assert.equal(isNetworkFetchError({ code: "ENOTFOUND" }), true)

  const resolvedString = resolveServerQueryError("raw internal string", {
    fallbackMessage: "일시적인 오류로 정보를 불러오지 못했어요.",
  })
  assert.deepEqual(resolvedString, {
    kind: "general",
    message: "일시적인 오류로 정보를 불러오지 못했어요.",
  })
})
