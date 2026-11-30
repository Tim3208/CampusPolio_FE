import { ApiError } from "./types"

export type ServerQueryErrorKind =
  | "network"
  | "unauthorized"
  | "forbidden"
  | "general"

export type ServerQueryErrorInfo = {
  kind: ServerQueryErrorKind
  message: string
}

export type ServerQueryErrorOptions = {
  networkMessage?: string
  unauthorizedMessage?: string
  forbiddenMessage?: string
  fallbackMessage?: string
}

const DEFAULT_NETWORK_ERROR_MESSAGE =
  "네트워크 상태를 확인하고 잠시 후 다시 시도해 주세요."
const DEFAULT_UNAUTHORIZED_ERROR_MESSAGE = "로그인이 필요합니다."
const DEFAULT_FORBIDDEN_ERROR_MESSAGE = "접근 권한이 없습니다."
const DEFAULT_GENERAL_ERROR_MESSAGE =
  "일시적인 오류로 정보를 불러오지 못했어요. 잠시 후 다시 시도해 주세요."

const NETWORK_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "EPIPE",
  "ERR_NETWORK",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_SOCKET",
])

const NETWORK_ERROR_MESSAGE_PATTERN =
  /^(?:fetch failed|failed to fetch|load failed|networkerror\b|network request failed)\b|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|ECONNRESET|EAI_AGAIN|UND_ERR_/i

/**
 * 예외 객체나 중첩된 cause/AggregateError 체인에 네트워크 오류 코드가 있는지 검사한다.
 * @param error 검사할 예외 값
 * @param visited 순환 참조 방지용 방문 집합
 * @param depth 현재 탐색 깊이
 * @returns 알려진 네트워크 오류 코드 포함 여부
 */
function hasNetworkErrorCode(
  error: unknown,
  visited = new Set<unknown>(),
  depth = 0
): boolean {
  if (!error || typeof error !== "object" || depth > 5 || visited.has(error)) {
    return false
  }

  visited.add(error)

  const record = error as {
    code?: unknown
    cause?: unknown
    errors?: unknown
  }

  if (
    typeof record.code === "string" &&
    NETWORK_ERROR_CODES.has(record.code.toUpperCase())
  ) {
    return true
  }

  if (Array.isArray(record.errors)) {
    for (const nested of record.errors) {
      if (hasNetworkErrorCode(nested, visited, depth + 1)) {
        return true
      }
    }
  }

  if (record.cause) {
    return hasNetworkErrorCode(record.cause, visited, depth + 1)
  }

  return false
}

/**
 * 발생한 예외가 서버 연결 거부·시간 초과 등 네트워크 요청 실패인지 판별한다.
 * @param error catch 블록에서 받은 예외
 * @returns 네트워크 연결 실패 여부
 */
export function isNetworkFetchError(error: unknown): boolean {
  if (error instanceof ApiError) {
    return false
  }

  if (hasNetworkErrorCode(error)) {
    return true
  }

  if (error instanceof Error) {
    if (error.name === "AbortError" || error.name === "TimeoutError") {
      return true
    }

    if (NETWORK_ERROR_MESSAGE_PATTERN.test(error.message)) {
      return true
    }
  }

  return false
}

/**
 * 서버 조회 예외를 화면에 안전하게 표시할 사용자 안내 정보로 변환한다.
 * 원시 기술 오류(`fetch failed` 등)는 UI에 노출하지 않는다.
 * @param error 서버 조회 중 발생한 예외
 * @param options 화면별 안내 문구 재정의 옵션
 * @returns 오류 유형과 사용자 안내 문구
 */
export function resolveServerQueryError(
  error: unknown,
  options: ServerQueryErrorOptions = {}
): ServerQueryErrorInfo {
  if (isNetworkFetchError(error)) {
    return {
      kind: "network",
      message: options.networkMessage ?? DEFAULT_NETWORK_ERROR_MESSAGE,
    }
  }

  if (error instanceof ApiError) {
    if (error.status === 401) {
      return {
        kind: "unauthorized",
        message:
          options.unauthorizedMessage ?? DEFAULT_UNAUTHORIZED_ERROR_MESSAGE,
      }
    }

    if (error.status === 403) {
      return {
        kind: "forbidden",
        message: options.forbiddenMessage ?? DEFAULT_FORBIDDEN_ERROR_MESSAGE,
      }
    }
  }

  return {
    kind: "general",
    message: options.fallbackMessage ?? DEFAULT_GENERAL_ERROR_MESSAGE,
  }
}

/**
 * 서버 조회 실패의 최소 진단 정보만 서버 콘솔에 기록한다.
 * 쿠키·헤더·본문·개인정보는 남기지 않는다.
 * @param scope 실패한 서버 조회 위치 식별자
 * @param error 원본 예외
 * @param resolved 사용자용으로 분류된 오류 정보
 */
export function logServerQueryError(
  scope: string,
  error: unknown,
  resolved: ServerQueryErrorInfo
) {
  const diagnostic: Record<string, string | number | undefined> = {
    kind: resolved.kind,
    name: error instanceof Error ? error.name : typeof error,
    scope,
  }

  if (error instanceof ApiError) {
    diagnostic.status = error.status
    if (error.code) {
      diagnostic.code = error.code
    }
  } else if (
    error &&
    typeof error === "object" &&
    "cause" in error &&
    error.cause &&
    typeof error.cause === "object" &&
    "code" in error.cause &&
    typeof error.cause.code === "string"
  ) {
    diagnostic.code = error.cause.code
  }

  console.error("[server-query-error]", diagnostic)
}
