import {
  authApiPaths,
  authErrorCodes,
  buildApiUrl,
  isRefreshExcludedAuthPathname,
  mockConfig,
} from "@/shared/config"

import {
  notifyAuthSessionAuthenticated,
  notifyAuthSessionCleared,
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
let browserAuthEpoch = 0
let completedBrowserRefreshSeq = 0

/**
 * 현재 실행 환경이 브라우저 런타임인지 확인한다.
 * SSR 환경에서는 자동 Refresh 및 모듈 전역 상태 접근을 비활성화한다.
 * @returns 브라우저 런타임 여부
 */
function isBrowserRuntime(): boolean {
  return typeof window !== "undefined"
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
 * 실행 환경에 맞춰 공유 Mock 저장소를 통해서만 Mock API 요청을 처리한다.
 * Server Action 실패 시 브라우저 로컬 저장소로 중복 재실행하지 않고 전송 오류를 호출자에게 전달한다.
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

  if (actionResult.ok) {
    syncBrowserMockSessionCookie(actionResult)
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
 * 진행 중인 브라우저 토큰 재발급 요청을 네트워크 계층까지 취소하고 세대를 전환한다.
 * 로그인·로그아웃·회원탈퇴가 시작되거나 완료될 때 이전 세대의 늦은 Refresh `Set-Cookie`나 재전송이 섞이지 않게 한다.
 */
function advanceBrowserAuthEpochAndAbortRefresh(): void {
  if (!isBrowserRuntime()) {
    return
  }

  browserAuthEpoch += 1
  completedBrowserRefreshSeq = 0

  const controller = activeBrowserRefreshAbortController
  activeBrowserRefreshAbortController = null
  activeBrowserRefreshPromise = null
  controller?.abort()
}

/**
 * 로그인·로그아웃·회원탈퇴 요청이 성공했을 때 브라우저 인증 세션 세대와 구독 상태를 동기화한다.
 * @param action 완료된 인증 수명주기 변경 종류
 */
function completeBrowserAuthLifecycleMutation(
  action: BrowserAuthLifecycleAction | null
): void {
  if (!action || !isBrowserRuntime()) {
    return
  }

  advanceBrowserAuthEpochAndAbortRefresh()

  if (action === "login") {
    notifyAuthSessionAuthenticated()
    return
  }

  notifyAuthSessionCleared("logged-out")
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
 * `POST /api/auth/refresh` 전용 요청을 수행하고 응답 형식을 엄격히 검증한다.
 * HTTP 200에서 `success: true` wrapper가 없는 임의 객체(`{}` 등)는 유효한 재발급으로 인정하지 않는다.
 * @param signal 세션 전환 시 재발급 요청 자체를 중단하기 위한 내부 `AbortSignal`
 */
async function executeBrowserRefreshRequest(signal: AbortSignal): Promise<void> {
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

    return
  }

  const response = await fetch(buildApiUrl(authApiPaths.refresh), {
    cache: "no-store",
    credentials: "include",
    method: "POST",
    signal,
  })

  if (response.status === 204) {
    return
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
      apiResponse,
      apiResponse?.code
    )
  }

  if (!hasApiSuccessField(rawPayload) || rawPayload.success !== true) {
    throw new ApiError("서버 응답 형식이 올바르지 않습니다.", response.status)
  }
}

/**
 * 발생한 오류가 브라우저에서 자동 Access Token 재발급을 수행할 조건을 충족하는지 판별한다.
 * 요청 시작 이후 인증 세대(`browserAuthEpoch`)가 바뀐 경우에는 재발급이나 재전송을 시작하지 않는다.
 * @param pathname 정규화된 API pathname
 * @param init 원본 요청 옵션
 * @param error 첫 요청에서 발생한 예외
 * @param requestEpochAtStart 원본 요청을 시작할 때의 인증 세대 번호
 * @returns 자동 재발급 수행 대상 여부
 */
function shouldAttemptBrowserTokenRefresh(
  pathname: string,
  init: ApiRequestInit,
  error: unknown,
  requestEpochAtStart: number
): error is ApiError {
  if (!isBrowserRuntime()) {
    return false
  }

  if (browserAuthEpoch !== requestEpochAtStart) {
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
 * Refresh API가 401을 반환한 경우에만 로그인 만료로 판정해 인증 상태를 초기화하며, 네트워크·5xx 오류는 초기화하지 않는다.
 * @returns 토큰 재발급 완료 Promise
 */
function refreshBrowserAccessToken(): Promise<void> {
  if (activeBrowserRefreshPromise) {
    return activeBrowserRefreshPromise
  }

  const refreshEpoch = browserAuthEpoch
  const refreshAbortController = new AbortController()
  activeBrowserRefreshAbortController = refreshAbortController

  const refreshTask = (async () => {
    try {
      await executeBrowserRefreshRequest(refreshAbortController.signal)

      if (isBrowserRuntime() && refreshEpoch === browserAuthEpoch) {
        completedBrowserRefreshSeq += 1
      }
    } catch (refreshError) {
      if (
        isBrowserRuntime() &&
        refreshEpoch === browserAuthEpoch &&
        !refreshAbortController.signal.aborted &&
        refreshError instanceof ApiError &&
        refreshError.status === 401
      ) {
        notifyAuthSessionCleared("session-expired")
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
  const pathname = extractApiPathname(path)
  const lifecycleAction = isBrowserRuntime()
    ? getBrowserAuthLifecycleAction(pathname, init.method)
    : null

  if (lifecycleAction) {
    advanceBrowserAuthEpochAndAbortRefresh()
  }

  const requestEpochAtStart = isBrowserRuntime() ? browserAuthEpoch : 0
  const refreshSeqAtStart = isBrowserRuntime() ? completedBrowserRefreshSeq : 0

  try {
    const response = await executeSingleApiRequest<TData>(path, init)
    completeBrowserAuthLifecycleMutation(lifecycleAction)
    return response
  } catch (initialError) {
    if (
      !shouldAttemptBrowserTokenRefresh(
        pathname,
        init,
        initialError,
        requestEpochAtStart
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

        // 재발급 대기 중 로그인·로그아웃·탈퇴로 세션 세대가 바뀌어 내부 취소된 경우 원본 401 오류를 그대로 반환한다.
        if (browserAuthEpoch !== requestEpochAtStart) {
          throw initialError
        }

        throw refreshError
      }
    }

    if (init.signal?.aborted) {
      throw createAbortError(init.signal)
    }

    if (browserAuthEpoch !== requestEpochAtStart) {
      throw initialError
    }

    const retriedResponse = await executeSingleApiRequest<TData>(path, init)

    if (browserAuthEpoch === requestEpochAtStart) {
      completeBrowserAuthLifecycleMutation(lifecycleAction)
    }

    return retriedResponse
  }
}
