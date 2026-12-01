import {
  authApiPaths,
  authErrorCodes,
  buildApiUrl,
  isRefreshExcludedAuthPathname,
  mockConfig,
} from "@/shared/config"

import {
  broadcastCrossTabAuthSync,
  notifyAuthSessionAuthenticated,
  notifyAuthSessionCleared,
  registerCrossTabAuthSyncHandler,
} from "./auth-session"
import {
  resolveMockApiExecution,
  type SerializedMockFilePayload,
} from "./mock-auth"
import { executeMockApiOnServer } from "./mock-server-action"
import { ApiError, type ApiResponse } from "./types"

export type ApiRequestInit = Omit<RequestInit, "body"> & {
  body?: BodyInit | Record<string, unknown> | null
}

type BrowserAuthLifecycleAction = "login" | "logout" | "withdraw"

let activeBrowserRefreshPromise: Promise<void> | null = null
let activeBrowserRefreshAbortController: AbortController | null = null
let activeBrowserLifecycleCount = 0
let latestBrowserLifecycleSeq = 0
let browserAuthEpoch = 0
let completedBrowserRefreshSeq = 0
let knownBrowserActorId: number | null = null
let lastBrowserWindowRef: unknown = null

/**
 * 현재 실행 환경이 브라우저 런타임인지 확인한다.
 * SSR 환경에서는 자동 Refresh 및 모듈 전역 상태 접근을 비활성화한다.
 * 테스트 등에서 `window` 객체가 새로 교체된 경우 이전 런타임 상태를 초기화하고 멀티탭 채널을 다시 연결한다.
 * @returns 브라우저 런타임 여부
 */
function isBrowserRuntime(): boolean {
  if (typeof window === "undefined") {
    return false
  }

  const currentWindow = (globalThis as { window?: unknown }).window

  if (lastBrowserWindowRef !== currentWindow) {
    lastBrowserWindowRef = currentWindow
    activeBrowserRefreshAbortController?.abort()
    activeBrowserRefreshAbortController = null
    activeBrowserRefreshPromise = null
    activeBrowserLifecycleCount = 0
    latestBrowserLifecycleSeq += 1
    browserAuthEpoch += 1
    completedBrowserRefreshSeq = 0
    knownBrowserActorId = null

    registerCrossTabAuthSyncHandler((message) => {
      latestBrowserLifecycleSeq += 1

      if (message.type === "lifecycle-start") {
        advanceBrowserAuthEpochAndAbortRefresh({
          broadcast: false,
          nextActorId: null,
        })
        return
      }

      if (message.type === "authenticated") {
        advanceBrowserAuthEpochAndAbortRefresh({
          broadcast: false,
          nextActorId:
            typeof message.actorId === "number" ? message.actorId : null,
        })
        return
      }

      advanceBrowserAuthEpochAndAbortRefresh({
        broadcast: false,
        nextActorId: null,
      })
    })
  }

  return true
}

/**
 * 현재 브라우저 세션에서 완료된 Access Token 재발급 누적 횟수를 반환한다.
 * SSR 환경에서는 항상 `0`을 반환한다.
 * @returns 재발급 누적 시퀀스 번호
 */
export function getBrowserRefreshSequence(): number {
  return isBrowserRuntime() ? completedBrowserRefreshSeq : 0
}

/**
 * 요청 body가 JSON 직렬화 대상인 일반 객체인지 확인한다.
 * `FormData`, `Blob`, `URLSearchParams`, `ArrayBuffer`, `ReadableStream` 등 바이너리·스트림 본문은 제외한다.
 * @param body API 요청 body
 * @returns plain object 형태의 JSON body 여부
 */
function isJsonBody(
  body: ApiRequestInit["body"]
): body is Record<string, unknown> {
  if (!body || typeof body !== "object") {
    return false
  }

  if (typeof FormData !== "undefined" && body instanceof FormData) {
    return false
  }

  if (typeof Blob !== "undefined" && body instanceof Blob) {
    return false
  }

  if (
    typeof URLSearchParams !== "undefined" &&
    body instanceof URLSearchParams
  ) {
    return false
  }

  if (
    typeof ArrayBuffer !== "undefined" &&
    (body instanceof ArrayBuffer || ArrayBuffer.isView(body))
  ) {
    return false
  }

  if (
    typeof ReadableStream !== "undefined" &&
    body instanceof ReadableStream
  ) {
    return false
  }

  return true
}

/**
 * 요청 본문이 토큰 재발급 이후 1회 재전송해도 안전한 형식인지 확인한다.
 * 일회성 `ReadableStream`은 첫 전송 시 잠기거나 소비되므로 자동 재시도에서 제외한다.
 * @param body API 요청 body
 * @returns 재전송 가능 여부
 */
function isReplayableRequestBody(body: ApiRequestInit["body"]): boolean {
  if (
    typeof ReadableStream !== "undefined" &&
    body instanceof ReadableStream
  ) {
    return false
  }

  return true
}

/**
 * API 요청 경로에서 쿼리스트링·해시 및 끝 슬래시를 제거한 정규화 pathname을 추출한다.
 * @param path `/`로 시작하는 API path
 * @returns 정규화된 pathname
 */
function extractApiPathname(path: `/${string}`): string {
  const url = new URL(path, "https://campus-polio.local")

  return url.pathname.length > 1
    ? url.pathname.replace(/\/+$/, "")
    : url.pathname
}

/**
 * 값이 일반 객체 형태인지 확인한다.
 * @param value 검사할 값
 * @returns 일반 객체 여부
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

/**
 * 인증/사용자 응답의 `data.id`에서 양수 숫자형 사용자 ID를 추출한다.
 * @param data 응답 `data` 필드 값
 * @returns 사용자 ID 또는 `null`
 */
function extractActorIdFromData(data: unknown): number | null {
  if (
    isRecord(data) &&
    typeof data.id === "number" &&
    Number.isFinite(data.id) &&
    data.id > 0
  ) {
    return data.id
  }

  return null
}

/**
 * JSON payload가 기존 API wrapper 형식인지 확인한다.
 * @param payload API JSON payload
 * @returns success 필드를 가진 API wrapper 여부
 */
function hasApiSuccessField<TData>(
  payload: unknown
): payload is ApiResponse<TData> {
  return isRecord(payload) && typeof payload.success === "boolean"
}

/**
 * fetch에서 파싱한 JSON payload를 공통 API 응답 형태로 정규화한다.
 * `success` 필드가 없는 비정상 HTTP 오류(4xx/5xx) 응답에서도 최상위 `code`와 `message`를 보존한다.
 * @param payload fetch에서 파싱한 JSON payload
 * @param responseOk HTTP 상태 코드가 2xx 성공 범위인지 여부
 * @returns 공통 API 응답 형식
 */
function normalizeApiResponse<TData>(
  payload: unknown,
  responseOk: boolean
): ApiResponse<TData> | undefined {
  if (payload === undefined) {
    return undefined
  }

  if (hasApiSuccessField<TData>(payload)) {
    const rawRecord = payload as Record<string, unknown>
    const normalized: ApiResponse<TData> = {
      ...(payload as ApiResponse<TData>),
      success: payload.success,
    }

    if (typeof rawRecord.code === "string") {
      normalized.code = rawRecord.code
    } else {
      delete normalized.code
    }

    if (typeof rawRecord.message === "string") {
      normalized.message = rawRecord.message
    } else {
      delete normalized.message
    }

    return normalized
  }

  const message =
    isRecord(payload) && typeof payload.message === "string"
      ? payload.message
      : undefined

  if (!responseOk) {
    const code =
      isRecord(payload) && typeof payload.code === "string"
        ? payload.code
        : undefined

    return {
      ...(code !== undefined ? { code } : {}),
      ...(message !== undefined ? { message } : {}),
      success: false,
    }
  }

  return {
    success: true,
    data: payload as TData,
    message,
  }
}

/**
 * fetch 응답에서 JSON payload를 안전하게 읽는다.
 * @param response fetch 응답 객체
 * @returns 유효한 JSON 응답이면 파싱된 payload, 비JSON·빈 본문·파싱 실패면 undefined
 */
async function readJsonPayload(response: Response) {
  const contentType = response.headers.get("content-type")

  if (!contentType?.toLowerCase().includes("application/json")) {
    return undefined
  }

  const rawText = await response.text()

  if (!rawText.trim()) {
    return undefined
  }

  try {
    return JSON.parse(rawText) as unknown
  } catch {
    return undefined
  }
}

/**
 * 브라우저 Mock 요청을 Server Action에 전달할 수 있도록 FormData 본문을 직렬화한다.
 * @param body 원본 요청 body
 * @returns Server Action 전달이 가능한 직렬화 본문
 */
function serializeBodyForMockServerAction(
  body: ApiRequestInit["body"]
): Record<string, unknown> | SerializedMockFilePayload | string | null | undefined {
  if (body === undefined || body === null || typeof body === "string") {
    return body
  }

  if (typeof FormData !== "undefined" && body instanceof FormData) {
    const formFile = body.get("file")

    if (typeof File !== "undefined" && formFile instanceof File) {
      return {
        __mockSerializedFile: true,
        file: {
          name: formFile.name,
          size: formFile.size,
          type: formFile.type,
        },
      }
    }

    return {
      __mockSerializedFile: true,
      file: null,
    }
  }

  if (isJsonBody(body)) {
    return body
  }

  return null
}

/**
 * 서버가 발급한 고유 Mock 세션 토큰 또는 로그아웃 폐기 지시에 맞춰 현재 브라우저 쿠키만 갱신한다.
 * @param options 성공한 Mock 응답과 세션 쿠키 변경 지시
 */
function syncBrowserMockSessionCookie(options: {
  response: ApiResponse<unknown>
  issuedAccessToken?: string
  clearAccessToken?: boolean
}) {
  if (typeof document === "undefined" || !options.response.success) {
    return
  }

  if (options.issuedAccessToken) {
    document.cookie = `accessToken=${options.issuedAccessToken}; path=/; SameSite=Lax`
    return
  }

  if (options.clearAccessToken) {
    document.cookie = "accessToken=; path=/; max-age=0; SameSite=Lax"
  }
}

/**
 * 취소된 `AbortSignal`로부터 표준 `AbortError` 예외 객체를 생성한다.
 * @param signal 취소된 `AbortSignal`
 * @returns 호출자에게 전달할 취소 예외 값
 */
function createAbortError(signal: AbortSignal): unknown {
  if (signal.reason !== undefined) {
    return signal.reason
  }

  if (typeof DOMException !== "undefined") {
    return new DOMException("The operation was aborted.", "AbortError")
  }

  const fallback = new Error("The operation was aborted.")
  fallback.name = "AbortError"
  return fallback
}

/**
 * 요청 pathname과 메서드가 세션 주체를 바꾸는 인증 수명주기 변경 동작인지 판별한다.
 * @param pathname 정규화된 API pathname
 * @param method HTTP 메서드 문자열
 * @returns 인증 수명주기 변경 종류 또는 일반 요청 `null`
 */
function getBrowserAuthLifecycleAction(
  pathname: string,
  method: string | undefined
): BrowserAuthLifecycleAction | null {
  const normalizedMethod = (method ?? "GET").toUpperCase()

  if (pathname === authApiPaths.login && normalizedMethod === "POST") {
    return "login"
  }

  if (pathname === authApiPaths.logout && normalizedMethod === "POST") {
    return "logout"
  }

  if (pathname === authApiPaths.me && normalizedMethod === "DELETE") {
    return "withdraw"
  }

  return null
}

/**
 * 실행 환경에 맞춰 공유 Mock 저장소를 통해서만 Mock API 요청을 처리한다.
 * Server Action 대기 중 요청이 취소되거나 인증 세대가 바뀌면 늦게 도착한 세션 쿠키 반영을 차단한다.
 * @param path 요청 API path
 * @param init 요청 옵션
 * @returns 처리된 Mock 응답 또는 미처리 시 undefined
 */
async function resolveRuntimeMockResponse<TData>(
  path: `/${string}`,
  init: ApiRequestInit
): Promise<ApiResponse<TData> | undefined> {
  if (!mockConfig.useMockApi) {
    return undefined
  }

  if (!isBrowserRuntime()) {
    const execution = resolveMockApiExecution<TData>(
      path,
      init.method,
      init.body,
      init.headers
    )

    if (!execution) {
      return undefined
    }

    syncBrowserMockSessionCookie(execution)
    return execution.response
  }

  if (init.signal?.aborted) {
    throw createAbortError(init.signal)
  }

  const mockEpochAtStart = browserAuthEpoch

  const explicitCookie = init.headers
    ? new Headers(init.headers).get("cookie")
    : null
  const cookieHeader =
    explicitCookie !== null
      ? explicitCookie
      : typeof document !== "undefined"
        ? document.cookie
        : ""

  const actionResult = await executeMockApiOnServer<TData>({
    body: serializeBodyForMockServerAction(init.body),
    cookieHeader,
    method: init.method,
    path,
  })

  if (init.signal?.aborted) {
    throw createAbortError(init.signal)
  }

  if (actionResult.ok) {
    if (browserAuthEpoch === mockEpochAtStart) {
      syncBrowserMockSessionCookie(actionResult)
    }
    return actionResult.response
  }

  if (actionResult.notHandled) {
    return undefined
  }

  throw new ApiError(
    actionResult.message,
    actionResult.status,
    actionResult.response,
    actionResult.code
  )
}

/**
 * 공유 Refresh Promise 자체는 취소하지 않으면서 개별 호출자의 `AbortSignal` 취소만 즉시 반영한다.
 * @param promise 대기할 공유 Promise
 * @param signal 개별 요청의 `AbortSignal`
 * @returns 완료된 Promise 결과
 */
function waitForPromiseWithAbort<T>(
  promise: Promise<T>,
  signal?: AbortSignal | null
): Promise<T> {
  if (!signal) {
    return promise
  }

  if (signal.aborted) {
    return Promise.reject(createAbortError(signal))
  }

  return new Promise<T>((resolve, reject) => {
    /** 개별 요청의 취소 신호가 발생하면 대기 중인 호출자만 즉시 종료한다. */
    const handleAbort = () => {
      reject(createAbortError(signal))
    }

    signal.addEventListener("abort", handleAbort, { once: true })

    promise.then(
      (value) => {
        signal.removeEventListener("abort", handleAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener("abort", handleAbort)
        reject(error)
      }
    )
  })
}

/**
 * 진행 중인 브라우저 토큰 재발급 요청을 네트워크 계층까지 취소하고 세대를 전환한다.
 * 현재 탭 또는 다른 탭에서 로그인·로그아웃·탈퇴·Refresh 401이 발생할 때 늦은 재발급이나 재전송이 섞이지 않게 한다.
 * @param options 다른 탭으로의 시작 신호 전파 여부 및 갱신할 현재 사용자 ID
 */
function advanceBrowserAuthEpochAndAbortRefresh(options?: {
  broadcast?: boolean
  nextActorId?: number | null
}): void {
  if (!isBrowserRuntime()) {
    return
  }

  browserAuthEpoch += 1
  completedBrowserRefreshSeq = 0

  if (options && "nextActorId" in options) {
    knownBrowserActorId = options.nextActorId ?? null
  } else {
    knownBrowserActorId = null
  }

  const controller = activeBrowserRefreshAbortController
  activeBrowserRefreshAbortController = null
  activeBrowserRefreshPromise = null
  controller?.abort()

  if (options?.broadcast) {
    broadcastCrossTabAuthSync({ type: "lifecycle-start" })
  }
}

/**
 * 로그인·로그아웃·회원탈퇴 요청이 성공했을 때 브라우저 인증 세션 세대와 멀티탭 구독 상태를 동기화한다.
 * @param action 완료된 인증 수명주기 변경 종류
 * @param responseData 응답 데이터(로그인 시 사용자 ID 추출용)
 */
function completeBrowserAuthLifecycleMutation(
  action: BrowserAuthLifecycleAction | null,
  responseData?: unknown
): void {
  if (!action || !isBrowserRuntime()) {
    return
  }

  const loggedInActorId =
    action === "login" ? extractActorIdFromData(responseData) : null

  advanceBrowserAuthEpochAndAbortRefresh({
    broadcast: false,
    nextActorId: loggedInActorId,
  })

  if (action === "login") {
    notifyAuthSessionAuthenticated({
      actorId: loggedInActorId,
      broadcast: true,
    })
    return
  }

  notifyAuthSessionCleared("logged-out", { broadcast: true })
}

/**
 * `GET /api/users/me` 성공 응답에서 확인된 현재 세션 사용자 ID를 기록한다.
 * @param pathname 정규화된 API pathname
 * @param method HTTP 메서드 문자열
 * @param responseData 응답 데이터
 * @param requestEpochAtStart 요청 시작 당시의 인증 세대 번호
 */
function recordKnownActorFromUserQuery(
  pathname: string,
  method: string | undefined,
  responseData: unknown,
  requestEpochAtStart: number
): void {
  if (!isBrowserRuntime() || browserAuthEpoch !== requestEpochAtStart) {
    return
  }

  if (pathname === authApiPaths.me && (method ?? "GET").toUpperCase() === "GET") {
    const actorId = extractActorIdFromData(responseData)
    if (actorId !== null) {
      knownBrowserActorId = actorId
    }
  }
}

/**
 * 단일 API 요청(내장 Mock 또는 실제 `fetch`)을 재발급 없이 1회 수행한다.
 * @param path `/`로 시작하는 API path
 * @param init fetch 요청 옵션과 JSON body
 * @returns 파싱된 API 응답
 */
async function executeSingleApiRequest<TData>(
  path: `/${string}`,
  init: ApiRequestInit
): Promise<ApiResponse<TData>> {
  const mockResponse = await resolveRuntimeMockResponse<TData>(path, init)

  if (mockResponse) {
    return mockResponse
  }

  const headers = new Headers(init.headers)
  const body = isJsonBody(init.body) ? JSON.stringify(init.body) : init.body

  if (isJsonBody(init.body) && !headers.has("content-type")) {
    headers.set("content-type", "application/json")
  }

  const response = await fetch(buildApiUrl(path), {
    ...init,
    body,
    credentials: "include",
    headers,
  })

  if (response.status === 204) {
    return {
      success: true,
    } as ApiResponse<TData>
  }

  const rawPayload = await readJsonPayload(response)
  const apiResponse = normalizeApiResponse<TData>(rawPayload, response.ok)

  if (!response.ok || apiResponse?.success === false) {
    const message =
      typeof apiResponse?.message === "string" && apiResponse.message.trim()
        ? apiResponse.message
        : "요청을 처리하지 못했습니다."

    throw new ApiError(
      message,
      response.status,
      apiResponse,
      apiResponse?.code
    )
  }

  if (!apiResponse) {
    throw new ApiError("서버 응답 형식이 올바르지 않습니다.", response.status)
  }

  return apiResponse
}

/**
 * `POST /api/auth/refresh` 전용 요청을 수행하고 응답 형식을 검증한 뒤 재발급된 사용자 ID(있는 경우)를 반환한다.
 * `204 No Content` 및 `api.md` 스키마의 JSON 객체 성공 응답은 허용하되, 비JSON 응답이나 `success: false` 응답은 거부한다.
 * @param signal 세션 전환 시 재발급 요청 자체를 중단하기 위한 내부 `AbortSignal`
 * @returns 응답 본문에 포함된 사용자 ID 또는 `null`
 */
async function executeBrowserRefreshRequest(
  signal: AbortSignal
): Promise<number | null> {
  const mockResponse = await resolveRuntimeMockResponse(authApiPaths.refresh, {
    method: "POST",
    signal,
  })

  if (mockResponse) {
    if (!mockResponse.success) {
      throw new ApiError(
        mockResponse.message || "토큰을 재발급하지 못했습니다.",
        200,
        mockResponse,
        mockResponse.code
      )
    }

    return extractActorIdFromData(mockResponse.data)
  }

  const response = await fetch(buildApiUrl(authApiPaths.refresh), {
    cache: "no-store",
    credentials: "include",
    method: "POST",
    signal,
  })

  if (response.status === 204) {
    return null
  }

  const rawPayload = await readJsonPayload(response)
  const apiResponse = normalizeApiResponse(rawPayload, response.ok)

  if (!response.ok || apiResponse?.success === false) {
    const message =
      typeof apiResponse?.message === "string" && apiResponse.message.trim()
        ? apiResponse.message
        : "요청을 처리하지 못했습니다."

    throw new ApiError(
      message,
      response.status,
      response.status === 401 ? apiResponse : undefined,
      response.status === 401 ? apiResponse?.code : undefined
    )
  }

  if (
    !apiResponse ||
    !isRecord(rawPayload) ||
    ("success" in rawPayload && typeof rawPayload.success !== "boolean")
  ) {
    throw new ApiError("서버 응답 형식이 올바르지 않습니다.", response.status)
  }

  return (
    extractActorIdFromData(apiResponse.data) ??
    extractActorIdFromData(rawPayload)
  )
}

/**
 * 발생한 오류가 브라우저에서 자동 Access Token 재발급을 수행할 조건을 충족하는지 판별한다.
 * 인증·탈퇴 수명주기 요청(`login`·`logout`·`DELETE /api/users/me`)과 세대·사용자 불일치 요청은 재발급에서 제외한다.
 * @param pathname 정규화된 API pathname
 * @param lifecycleAction 인증 수명주기 동작 여부
 * @param init 원본 요청 옵션
 * @param error 첫 요청에서 발생한 예외
 * @param requestEpochAtStart 원본 요청을 시작할 때의 인증 세대 번호
 * @param actorIdAtStart 원본 요청을 시작할 때 알고 있던 사용자 ID
 * @returns 자동 재발급 수행 대상 여부
 */
function shouldAttemptBrowserTokenRefresh(
  pathname: string,
  lifecycleAction: BrowserAuthLifecycleAction | null,
  init: ApiRequestInit,
  error: unknown,
  requestEpochAtStart: number,
  actorIdAtStart: number | null
): error is ApiError {
  if (
    !isBrowserRuntime() ||
    lifecycleAction !== null ||
    activeBrowserLifecycleCount > 0
  ) {
    return false
  }

  if (browserAuthEpoch !== requestEpochAtStart) {
    return false
  }

  if (
    actorIdAtStart !== null &&
    knownBrowserActorId !== null &&
    actorIdAtStart !== knownBrowserActorId
  ) {
    return false
  }

  if (init.signal?.aborted) {
    return false
  }

  if (!isReplayableRequestBody(init.body)) {
    return false
  }

  if (isRefreshExcludedAuthPathname(pathname)) {
    return false
  }

  return (
    error instanceof ApiError &&
    error.status === 401 &&
    error.code === authErrorCodes.accessTokenExpired
  )
}

/**
 * 브라우저에서 Single-flight 방식으로 `POST /api/auth/refresh`를 단 1회만 실행하고 진행 중인 Promise를 공유한다.
 * Refresh API가 401을 반환하면 인증 세대를 즉시 전환해 지연 도착한 구 세대 401의 중복 재발급을 막고 인증 상태를 초기화한다.
 * 또한 다른 탭의 계정 전환으로 재발급된 사용자 ID가 기존 사용자와 달라진 경우에도 세대를 전환해 타 계정 재전송을 차단한다.
 * @returns 토큰 재발급 완료 Promise
 */
function refreshBrowserAccessToken(): Promise<void> {
  if (activeBrowserRefreshPromise) {
    return activeBrowserRefreshPromise
  }

  const refreshEpoch = browserAuthEpoch
  const actorBeforeRefresh = knownBrowserActorId
  const refreshAbortController = new AbortController()
  activeBrowserRefreshAbortController = refreshAbortController

  const refreshTask = (async () => {
    try {
      const refreshedActorId = await executeBrowserRefreshRequest(
        refreshAbortController.signal
      )

      if (!isBrowserRuntime() || refreshEpoch !== browserAuthEpoch) {
        return
      }

      if (
        actorBeforeRefresh !== null &&
        refreshedActorId !== null &&
        refreshedActorId !== actorBeforeRefresh
      ) {
        // BroadcastChannel이 동작하지 않는 환경에서 다른 컨텍스트가 계정을 교체한 경우 세대를 바꿔 이전 요청 재전송을 차단한다.
        browserAuthEpoch += 1
        completedBrowserRefreshSeq = 0
        knownBrowserActorId = refreshedActorId
        notifyAuthSessionAuthenticated({
          actorId: refreshedActorId,
          broadcast: false,
        })
        return
      }

      if (refreshedActorId !== null) {
        knownBrowserActorId = refreshedActorId
      }
      completedBrowserRefreshSeq += 1
    } catch (refreshError) {
      if (
        isBrowserRuntime() &&
        refreshEpoch === browserAuthEpoch &&
        !refreshAbortController.signal.aborted &&
        refreshError instanceof ApiError &&
        refreshError.status === 401
      ) {
        browserAuthEpoch += 1
        completedBrowserRefreshSeq = 0
        knownBrowserActorId = null
        notifyAuthSessionCleared("session-expired", { broadcast: true })
      }

      throw refreshError
    }
  })().finally(() => {
    if (activeBrowserRefreshPromise === refreshTask) {
      activeBrowserRefreshPromise = null
    }
    if (activeBrowserRefreshAbortController === refreshAbortController) {
      activeBrowserRefreshAbortController = null
    }
  })

  activeBrowserRefreshPromise = refreshTask
  return refreshTask
}

/**
 * 공통 API 요청을 수행하고 mock mode, credentials, 204 빈 성공, JSON 오류 처리 및 브라우저 `ACCESS_TOKEN_EXPIRED` 자동 재발급(최대 1회 재시도)을 적용한다.
 * @param path `/`로 시작하는 API path
 * @param init fetch 요청 옵션과 JSON body
 * @returns 파싱된 API 응답
 */
export async function apiRequest<TData>(
  path: `/${string}`,
  init: ApiRequestInit = {}
): Promise<ApiResponse<TData>> {
  const browserRuntime = isBrowserRuntime()
  const windowAtStart = browserRuntime ? lastBrowserWindowRef : null
  const pathname = extractApiPathname(path)
  const lifecycleAction = browserRuntime
    ? getBrowserAuthLifecycleAction(pathname, init.method)
    : null

  const actorIdBeforeLifecycle = browserRuntime ? knownBrowserActorId : null
  let lifecycleSeqAtStart = 0

  if (lifecycleAction) {
    if (init.signal?.aborted) {
      throw createAbortError(init.signal)
    }
    activeBrowserLifecycleCount += 1
    latestBrowserLifecycleSeq += 1
    lifecycleSeqAtStart = latestBrowserLifecycleSeq
    advanceBrowserAuthEpochAndAbortRefresh({ broadcast: true })
  }

  const requestEpochAtStart = browserRuntime ? browserAuthEpoch : 0
  const refreshSeqAtStart = browserRuntime ? completedBrowserRefreshSeq : 0
  const actorIdAtStart = browserRuntime ? knownBrowserActorId : null

  try {
    const response = await executeSingleApiRequest<TData>(path, init)
    if (lifecycleAction) {
      if (!browserRuntime || lifecycleSeqAtStart === latestBrowserLifecycleSeq) {
        completeBrowserAuthLifecycleMutation(lifecycleAction, response.data)
      }
    } else if (!browserRuntime || browserAuthEpoch === requestEpochAtStart) {
      recordKnownActorFromUserQuery(
        pathname,
        init.method,
        response.data,
        requestEpochAtStart
      )
    }
    return response
  } catch (initialError) {
    if (
      lifecycleAction &&
      browserRuntime &&
      lifecycleSeqAtStart === latestBrowserLifecycleSeq &&
      !(initialError instanceof ApiError && initialError.status === 401) &&
      knownBrowserActorId === null &&
      actorIdBeforeLifecycle !== null
    ) {
      knownBrowserActorId = actorIdBeforeLifecycle
    }

    if (
      browserRuntime &&
      pathname === authApiPaths.refresh &&
      !init.signal?.aborted &&
      browserAuthEpoch === requestEpochAtStart &&
      activeBrowserLifecycleCount === 0 &&
      initialError instanceof ApiError &&
      initialError.status === 401
    ) {
      browserAuthEpoch += 1
      completedBrowserRefreshSeq = 0
      knownBrowserActorId = null
      notifyAuthSessionCleared("session-expired", { broadcast: true })
    }

    if (
      !shouldAttemptBrowserTokenRefresh(
        pathname,
        lifecycleAction,
        init,
        initialError,
        requestEpochAtStart,
        actorIdAtStart
      )
    ) {
      throw initialError
    }

    // 동일 인증 세대에서 원본 요청 전송 이후 이미 다른 요청이 토큰 재발급을 완료했다면 중복 Refresh 없이 바로 1회 재시도한다.
    const needsFreshTokenRefresh =
      activeBrowserRefreshPromise !== null ||
      completedBrowserRefreshSeq === refreshSeqAtStart

    if (needsFreshTokenRefresh) {
      try {
        await waitForPromiseWithAbort(refreshBrowserAccessToken(), init.signal)
      } catch (refreshError) {
        if (init.signal?.aborted) {
          throw createAbortError(init.signal)
        }

        if (refreshError instanceof ApiError) {
          throw refreshError
        }

        // 재발급 대기 중 로그인·로그아웃·탈퇴(현재 탭 또는 다른 탭)로 세션 세대가 바뀌어 내부 취소된 경우 원본 401 오류를 반환한다.
        if (browserAuthEpoch !== requestEpochAtStart) {
          throw initialError
        }

        throw refreshError
      }
    }

    if (init.signal?.aborted) {
      throw createAbortError(init.signal)
    }

    if (
      browserAuthEpoch !== requestEpochAtStart ||
      (actorIdAtStart !== null &&
        knownBrowserActorId !== null &&
        actorIdAtStart !== knownBrowserActorId)
    ) {
      throw initialError
    }

    const retriedResponse = await executeSingleApiRequest<TData>(path, init)

    if (browserAuthEpoch === requestEpochAtStart) {
      completeBrowserAuthLifecycleMutation(lifecycleAction, retriedResponse.data)
      recordKnownActorFromUserQuery(
        pathname,
        init.method,
        retriedResponse.data,
        requestEpochAtStart
      )
    }

    return retriedResponse
  } finally {
    if (
      lifecycleAction &&
      lastBrowserWindowRef === windowAtStart &&
      activeBrowserLifecycleCount > 0
    ) {
      activeBrowserLifecycleCount -= 1
    }
  }
}
