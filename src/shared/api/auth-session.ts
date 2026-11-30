export type AuthSessionClearReason = "session-expired" | "logged-out"

export type AuthSessionEvent =
  | {
      type: "authenticated"
    }
  | {
      type: "cleared"
      reason: AuthSessionClearReason
    }

export type AuthSessionListener = (event: AuthSessionEvent) => void

const browserAuthListeners = new Set<AuthSessionListener>()

/**
 * 현재 실행 환경이 브라우저 런타임인지 확인한다.
 * SSR 환경에서는 구독자 공유나 이벤트 발행을 수행하지 않는다.
 * @returns 브라우저 실행 환경 여부
 */
function isBrowserRuntime(): boolean {
  return typeof window !== "undefined"
}

/**
 * 등록된 브라우저 인증 상태 구독자들에게 이벤트를 안전하게 전달한다.
 * 개별 구독자에서 예외가 발생해도 API 요청 흐름이나 다른 구독자에 영향을 주지 않는다.
 * @param event 전달할 인증 세션 이벤트
 */
function emitBrowserAuthSessionEvent(event: AuthSessionEvent): void {
  if (!isBrowserRuntime() || browserAuthListeners.size === 0) {
    return
  }

  for (const listener of [...browserAuthListeners]) {
    try {
      listener(event)
    } catch {
      // 개별 UI 구독자의 예외가 공통 API 응답 흐름을 중단시키지 않도록 격리한다.
    }
  }
}

/**
 * 브라우저에서 로그인 성공·세션 만료·로그아웃 등 인증 상태 변화를 구독한다.
 * SSR 환경(`typeof window === "undefined"`)에서는 아무 상태도 등록하지 않는 no-op 해제 함수를 반환한다.
 * @param listener 인증 세션 이벤트 수신 콜백
 * @returns 구독 해제 함수
 */
export function subscribeAuthSession(
  listener: AuthSessionListener
): () => void {
  if (!isBrowserRuntime()) {
    return () => {}
  }

  browserAuthListeners.add(listener)

  return () => {
    browserAuthListeners.delete(listener)
  }
}

/**
 * 브라우저에서 로그인 성공으로 인증 세션이 수립되었음을 구독 UI에 알린다.
 */
export function notifyAuthSessionAuthenticated(): void {
  emitBrowserAuthSessionEvent({ type: "authenticated" })
}

/**
 * 브라우저에서 Refresh 401 만료 또는 명시적 로그아웃으로 인증 세션이 해제되었음을 구독 UI에 알린다.
 * @param reason 인증 세션 해제 사유 (`session-expired` | `logged-out`)
 */
export function notifyAuthSessionCleared(reason: AuthSessionClearReason): void {
  emitBrowserAuthSessionEvent({
    reason,
    type: "cleared",
  })
}
