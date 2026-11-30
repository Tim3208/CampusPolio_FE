export const authApiPaths = {
  login: "/api/auth/login",
  refresh: "/api/auth/refresh",
  me: "/api/users/me",
  logout: "/api/auth/logout",
  sendEmailCode: "/api/auth/email/send",
  verifyEmailCode: "/api/auth/email/verify",
  resendEmailCode: "/api/auth/email/resend",
} as const

export const authErrorCodes = {
  accessTokenExpired: "ACCESS_TOKEN_EXPIRED",
  accessTokenInvalid: "ACCESS_TOKEN_INVALID",
  authRequired: "AUTH_REQUIRED",
  unauthorized: "UNAUTHORIZED",
} as const

export type AuthErrorCode =
  (typeof authErrorCodes)[keyof typeof authErrorCodes]

const unauthorizedAuthErrorCodeSet: ReadonlySet<string> = new Set<string>(
  Object.values(authErrorCodes)
)

const refreshExcludedAuthPathnameSet: ReadonlySet<string> = new Set<string>([
  authApiPaths.login,
  authApiPaths.refresh,
  authApiPaths.logout,
])

/**
 * 오류 코드가 로그인 필요 또는 토큰 인증 실패 계열(`UNAUTHORIZED`, `AUTH_REQUIRED`, `ACCESS_TOKEN_EXPIRED`, `ACCESS_TOKEN_INVALID`)인지 판별한다.
 * @param code 서버 응답 또는 `ApiError`에 포함된 오류 코드
 * @returns 인증 실패 계열 코드 여부
 */
export function isUnauthorizedAuthErrorCode(
  code: string | undefined
): code is AuthErrorCode {
  return typeof code === "string" && unauthorizedAuthErrorCodeSet.has(code)
}

/**
 * 요청 URL pathname이 자동 토큰 재발급에서 제외해야 하는 인증 세션 엔드포인트(`/api/auth/login`, `/api/auth/refresh`, `/api/auth/logout`)인지 확인한다.
 * @param pathname 쿼리스트링이 제거된 요청 경로
 * @returns 자동 재발급 제외 대상 여부
 */
export function isRefreshExcludedAuthPathname(pathname: string): boolean {
  const normalizedPathname =
    pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname

  return refreshExcludedAuthPathnameSet.has(normalizedPathname)
}
