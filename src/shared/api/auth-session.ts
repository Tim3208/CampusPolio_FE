export type AuthSessionClearReason = "session-expired" | "logged-out"

export type AuthSessionEvent =
  | {
      type: "authenticated"
      actorId?: number | null
    }
  | {
      type: "cleared"
      reason: AuthSessionClearReason
    }

export type AuthSessionListener = (event: AuthSessionEvent) => void

export type CrossTabAuthSyncMessage =
  | {
      type: "lifecycle-start"
      tabId: string
    }
  | {
      type: "authenticated"
      actorId?: number | null
      tabId: string
    }
  | {
      type: "cleared"
      reason: AuthSessionClearReason
      tabId: string
    }
  | {
      type: "refresh-start"
      tabId: string
    }
  | {
      type: "refresh-succeeded"
      actorId: number | null
      tabId: string
    }
  | {
      type: "refresh-failed"
      status: number | null
      tabId: string
    }

type CrossTabSyncHandler = (message: CrossTabAuthSyncMessage) => void
type LocalAuthEventObserver = (event: AuthSessionEvent) => void

const AUTH_BROADCAST_CHANNEL_NAME = "campuspolio:auth-session"

const browserAuthListeners = new Set<AuthSessionListener>()
let crossTabSyncHandler: CrossTabSyncHandler | null = null
let localAuthEventObserver: LocalAuthEventObserver | null = null
let activeBroadcastChannel: BroadcastChannel | null = null
let activeBroadcastWindowRef: unknown = null
let localTabId = createRandomTabId()

/**
 * 현재 브라우저 탭 인스턴스를 식별할 임의 문자열을 생성한다.
 * @returns 탭 고유 식별자
 */
function createRandomTabId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID()
  }

  return `tab-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * 현재 실행 환경이 브라우저 런타임인지 확인한다.
 * SSR 환경에서는 구독자 공유나 이벤트 발행을 수행하지 않는다.
 * @returns 브라우저 실행 환경 여부
 */
function isBrowserRuntime(): boolean {
  return typeof window !== "undefined"
}

/**
 * JavaScript 안전 정수 범위 내의 양수 사용자 ID인지 검사한다.
 * 안전 정수 범위 밖의 `int64` 값은 반올림 충돌로 서로 다른 계정이 같은 숫자로 비교될 수 있으므로 일치 증명용 ID로 인정하지 않는다.
 * @param value 검사할 값
 * @returns 유효한 양의 안전 정수 사용자 ID 여부
 */
function isValidActorId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
}

/**
 * 수신한 메시지가 유효한 멀티탭 인증 동기화 메시지인지 검증한다.
 * 테스트 코드 등에서 `tabId` 없이 보낸 외부 메시지도 호환 수용하되 자기 자신의 `tabId` 메시지는 제외한다.
 * @param data BroadcastChannel 메시지 데이터
 * @returns 정규화된 동기화 메시지 또는 무효 시 `null`
 */
function parseCrossTabAuthSyncMessage(
  data: unknown
): CrossTabAuthSyncMessage | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return null
  }

  const record = data as Record<string, unknown>
  const incomingTabId =
    typeof record.tabId === "string" && record.tabId.length > 0
      ? record.tabId
      : "external-tab"

  if (incomingTabId === localTabId) {
    return null
  }

  if (record.type === "lifecycle-start") {
    return { tabId: incomingTabId, type: "lifecycle-start" }
  }

  if (record.type === "authenticated") {
    if (
      record.actorId !== undefined &&
      record.actorId !== null &&
      !isValidActorId(record.actorId)
    ) {
      return null
    }

    return {
      actorId: isValidActorId(record.actorId) ? record.actorId : null,
      tabId: incomingTabId,
      type: "authenticated",
    }
  }

  if (
    record.type === "cleared" &&
    (record.reason === "session-expired" || record.reason === "logged-out")
  ) {
    return {
      reason: record.reason,
      tabId: incomingTabId,
      type: "cleared",
    }
  }

  if (record.type === "refresh-start") {
    return { tabId: incomingTabId, type: "refresh-start" }
  }

  if (
    record.type === "refresh-succeeded" &&
    (record.actorId === null ||
      record.actorId === undefined ||
      isValidActorId(record.actorId))
  ) {
    return {
      actorId: isValidActorId(record.actorId) ? record.actorId : null,
      tabId: incomingTabId,
      type: "refresh-succeeded",
    }
  }

  if (
    record.type === "refresh-failed" &&
    (record.status === null || typeof record.status === "number")
  ) {
    return {
      status: record.status,
      tabId: incomingTabId,
      type: "refresh-failed",
    }
  }

  return null
}

/**
 * 같은 출처 탭 간 인증 세대·재발급 동기화를 위한 BroadcastChannel을 지연 생성한다.
 * Node 테스트 런타임에서 프로세스 종료가 지연되지 않도록 `unref()`가 있으면 함께 호출한다.
 * @returns 활성화된 BroadcastChannel 또는 미지원 환경 `null`
 */
function ensureBrowserBroadcastChannel(): BroadcastChannel | null {
  if (!isBrowserRuntime() || typeof BroadcastChannel === "undefined") {
    return null
  }

  const currentWindow = (globalThis as { window?: unknown }).window

  if (activeBroadcastChannel && activeBroadcastWindowRef === currentWindow) {
    return activeBroadcastChannel
  }

  if (activeBroadcastChannel) {
    try {
      activeBroadcastChannel.close()
    } catch {
      // 이전 채널 정리 실패는 무시한다.
    }
    activeBroadcastChannel = null
  }

  localTabId = createRandomTabId()

  try {
    const channel = new BroadcastChannel(AUTH_BROADCAST_CHANNEL_NAME)
    ;(channel as unknown as { unref?: () => void }).unref?.()

    channel.onmessage = (event: MessageEvent<unknown>) => {
      if (!isBrowserRuntime()) {
        return
      }

      const parsed = parseCrossTabAuthSyncMessage(event.data)
      if (!parsed) {
        return
      }

      crossTabSyncHandler?.(parsed)

      if (parsed.type === "authenticated") {
        emitLocalBrowserAuthSessionEvent({
          actorId: parsed.actorId ?? null,
          type: "authenticated",
        })
        return
      }

      if (parsed.type === "cleared") {
        emitLocalBrowserAuthSessionEvent({
          reason: parsed.reason,
          type: "cleared",
        })
      }
    }

    activeBroadcastChannel = channel
    activeBroadcastWindowRef = currentWindow
    return channel
  } catch {
    return null
  }
}

/**
 * 현재 탭에 등록된 브라우저 인증 상태 구독자들에게만 이벤트를 전달한다.
 * 개별 구독자에서 예외가 발생해도 API 요청 흐름이나 다른 구독자에 영향을 주지 않는다.
 * @param event 전달할 인증 세션 이벤트
 */
function emitLocalBrowserAuthSessionEvent(event: AuthSessionEvent): void {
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

export type OutgoingCrossTabAuthMessage =
  | {
      type: "lifecycle-start"
    }
  | {
      type: "authenticated"
      actorId?: number | null
    }
  | {
      type: "cleared"
      reason: AuthSessionClearReason
    }
  | {
      type: "refresh-start"
    }
  | {
      type: "refresh-succeeded"
      actorId: number | null
    }
  | {
      type: "refresh-failed"
      status: number | null
    }

/**
 * 다른 같은 출처 탭에 인증 세대·재발급 상태 변경 신호를 전파한다.
 * 토큰·이메일 등 민감정보는 전송하지 않는다.
 * @param message 전파할 동기화 메시지
 */
export function broadcastCrossTabAuthSync(
  message: OutgoingCrossTabAuthMessage
): void {
  const channel = ensureBrowserBroadcastChannel()
  if (!channel) {
    return
  }

  try {
    channel.postMessage({
      ...message,
      tabId: localTabId,
    })
  } catch {
    // 채널 전송이 차단된 환경에서도 현재 탭 동작은 그대로 유지한다.
  }
}

/**
 * 공통 API 클라이언트가 다른 탭의 동기화 메시지와 로컬 이벤트 발행을 수신하도록 핸들러를 등록한다.
 * @param handlers 멀티탭 메시지 및 로컬 이벤트 옵저버
 */
export function registerCrossTabAuthSyncHandler(handlers: {
  onCrossTabMessage: CrossTabSyncHandler
  onLocalEvent?: LocalAuthEventObserver
}): void {
  crossTabSyncHandler = handlers.onCrossTabMessage
  localAuthEventObserver = handlers.onLocalEvent ?? null
  ensureBrowserBroadcastChannel()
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

  ensureBrowserBroadcastChannel()
  browserAuthListeners.add(listener)

  return () => {
    browserAuthListeners.delete(listener)
  }
}

/**
 * 브라우저에서 로그인 성공으로 인증 세션이 수립되었음을 현재 탭과 다른 탭의 구독 UI에 알린다.
 * @param options 선택적 사용자 ID 및 멀티탭 브로드캐스트 여부
 */
export function notifyAuthSessionAuthenticated(options?: {
  actorId?: number | null
  broadcast?: boolean
}): void {
  if (!isBrowserRuntime()) {
    return
  }

  const normalizedActorId = isValidActorId(options?.actorId)
    ? options.actorId
    : null
  const event: AuthSessionEvent = {
    actorId: normalizedActorId,
    type: "authenticated",
  }

  localAuthEventObserver?.(event)

  if (options?.broadcast !== false) {
    broadcastCrossTabAuthSync({
      actorId: normalizedActorId,
      type: "authenticated",
    })
  }

  emitLocalBrowserAuthSessionEvent(event)
}

/**
 * 브라우저에서 Refresh 401 만료 또는 명시적 로그아웃으로 인증 세션이 해제되었음을 현재 탭과 다른 탭의 구독 UI에 알린다.
 * @param reason 인증 세션 해제 사유 (`session-expired` | `logged-out`)
 * @param options 멀티탭 브로드캐스트 여부
 */
export function notifyAuthSessionCleared(
  reason: AuthSessionClearReason,
  options?: {
    broadcast?: boolean
  }
): void {
  if (!isBrowserRuntime()) {
    return
  }

  const event: AuthSessionEvent = {
    reason,
    type: "cleared",
  }

  localAuthEventObserver?.(event)

  if (options?.broadcast !== false) {
    broadcastCrossTabAuthSync({
      reason,
      type: "cleared",
    })
  }

  emitLocalBrowserAuthSessionEvent(event)
}
