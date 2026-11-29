import { mockConfig, publicEnv } from "@/shared/config"

const accessTokenCookieName = "accessToken"

/**
 * 요청 Cookie 헤더 문자열에서 비어 있지 않은 `accessToken` 쿠키 쌍을 추출한다.
 * @param cookieHeader 수신한 `cookie` 헤더 원문
 * @returns `accessToken=<value>` 문자열. 없거나 값이 비어 있으면 undefined
 */
export function extractAccessTokenCookiePair(
  cookieHeader: string | null | undefined
): string | undefined {
  if (!cookieHeader) {
    return undefined
  }

  for (const segment of cookieHeader.split(";")) {
    const trimmed = segment.trim()

    if (!trimmed.startsWith(`${accessTokenCookieName}=`)) {
      continue
    }

    const tokenValue = trimmed.slice(accessTokenCookieName.length + 1).trim()

    if (tokenValue.length > 0) {
      return `${accessTokenCookieName}=${tokenValue}`
    }
  }

  return undefined
}

/**
 * SSR 요청에서 `accessToken` 쿠키가 있고 백엔드가 설정된 경우에만 전달용 headers를 만든다.
 * @param cookieHeader 수신한 `cookie` 헤더 원문
 * @returns 백엔드 전달용 `{ cookie }` 헤더 객체 또는 undefined
 */
export function getServerAccessTokenHeaders(
  cookieHeader: string | null | undefined
): { cookie: string } | undefined {
  const accessTokenPair = extractAccessTokenCookiePair(cookieHeader)

  if (!accessTokenPair) {
    return undefined
  }

  if (!publicEnv.apiBaseUrl && !mockConfig.useMockApi) {
    return undefined
  }

  return {
    cookie: accessTokenPair,
  }
}
