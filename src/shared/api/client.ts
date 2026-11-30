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

type RemoteRefreshOutcome =
  | { outcome: "succeeded"; actorId: number | null }
  | { outcome: "failed"; status: number | null }
  | { outcome: "aborted" }
  | { outcome: "timeout" }

type ActiveRemoteRefreshTracker = {
  epochAtStart: number
  promise: Promise<RemoteRefreshOutcome>
  resolve: (result: RemoteRefreshOutcome) => void
  timeoutId: ReturnType<typeof setTimeout>
}

type BrowserLockManagerLike = {
  request: <T>(
    name: string,
    options: { ifAvailable?: boolean; mode: "exclusive" | "shared" },
    callback: (lock: unknown) => Promise<T>
  ) => Promise<T>
}

const REMOTE_REFRESH_WAIT_TIMEOUT_MS = 3000
const CROSS_TAB_AUTH_LIFECYCLE_LOCK_NAME = "campuspolio:auth-lifecycle-lock"
const CROSS_TAB_AUTH_REFRESH_LOCK_NAME = "campuspolio:auth-refresh-lock"

let activeBrowserRefreshPromise: Promise<void> | null = null
let activeBrowserRefreshAbortController: AbortController | null = null
const remoteRefreshTrackers = new Map<string, ActiveRemoteRefreshTracker>()
let browserAuthEpoch = 0
let completedBrowserRefreshSeq = 0
let knownBrowserActorId: number | null = null
let lastBrowserWindowRef: unknown = null
let activeSharedLockLeaseCount = 0
let tabSharedLockReadyPromise: Promise<void> | null = null
let releaseTabSharedLock: (() => void) | null = null
let verifiedActorForCurrentSharedLease: {
  actorId: number
  epoch: number
} | null = null
let nextMountedScreenOwnerRegistrationId = 1
const mountedScreenOwners = new Map<number, number | "unsafe">()

/**
 * 특정 송신 탭(`tabId`)의 Refresh 대기 추적기를 지정한 결과로 종료하고 타이머를 정리한다.
 * @param tabId 송신 탭 식별자
 * @param outcome 해당 탭의 Refresh 결과
 */
function settleRemoteRefreshTrackerForTab(
  tabId: string,
  outcome: RemoteRefreshOutcome
): void {
  const tracker = remoteRefreshTrackers.get(tabId)
  if (!tracker) {
    return
  }

  remoteRefreshTrackers.delete(tabId)
  clearTimeout(tracker.timeoutId)
  tracker.resolve(outcome)
}

/**
 * 등록된 모든 원격 탭 Refresh 추적기를 일괄 종료하고 정리한다.
 * @param outcome 일괄 종료 사유
 */
function settleAllRemoteRefreshTrackers(outcome: RemoteRefreshOutcome): void {
  for (const [tabId, tracker] of [...remoteRefreshTrackers.entries()]) {
    remoteRefreshTrackers.delete(tabId)
    clearTimeout(tracker.timeoutId)
    tracker.resolve(outcome)
  }
}

/**
 * 다른 탭(`tabId`)에서 `refresh-start` 신호가 왔을 때 해당 탭 전용 완료 추적기를 등록한다.
 * @param tabId 재발급을 시작한 상대 탭 식별자
 */
function registerRemoteRefreshTrackerForTab(tabId: string): void {
  if (remoteRefreshTrackers.has(tabId)) {
    return
  }

  let resolveFn!: (result: RemoteRefreshOutcome) => void
  const promise = new Promise<RemoteRefreshOutcome>((resolve) => {
    resolveFn = resolve
  })

  const timeoutId = setTimeout(() => {
    const existing = remoteRefreshTrackers.get(tabId)
    if (existing?.promise === promise) {
      remoteRefreshTrackers.delete(tabId)
      resolveFn({ outcome: "timeout" })
    }
  }, REMOTE_REFRESH_WAIT_TIMEOUT_MS)
  ;(timeoutId as unknown as { unref?: () => void }).unref?.()

  remoteRefreshTrackers.set(tabId, {
    epochAtStart: browserAuthEpoch,
    promise,
    resolve: resolveFn,
    timeoutId,
  })
}

/**
 * 현재 진행 중인 모든 상대 탭 Refresh 추적기들을 관찰하여, 어느 한 탭이라도 성공하면 즉시 성공을 반환하고
 * 모든 상대 탭이 실패·시간초과로 끝났을 때만 마지막 실패 결과를 반환한다.
 * @returns 통합된 상대 탭 Refresh 결과
 */
async function waitForAnyPeerRefreshSuccess(): Promise<RemoteRefreshOutcome> {
  let lastFailure: RemoteRefreshOutcome = { outcome: "timeout" }

  while (remoteRefreshTrackers.size > 0) {
    const snapshots = [...remoteRefreshTrackers.entries()]
    const raced = await Promise.race(
      snapshots.map(async ([tabId, tracker]) => ({
        outcome: await tracker.promise,
        tabId,
      }))
    )

    if (raced.outcome.outcome === "succeeded") {
      return raced.outcome
    }

    if (raced.outcome.outcome === "aborted") {
      return raced.outcome
    }

    lastFailure = raced.outcome
  }

  return lastFailure
}

/**
 * 이벤트 루프의 매크로태스크 큐에 대기 중인 `BroadcastChannel` 메시지들이 먼저 처리되도록 한 턴 양보한다.
 */
function flushPendingCrossTabMessages(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0)
  })
}

/**
 * 현재 런타임이 교차 탭 쿠키 경합을 제어할 수 있는 Web Locks API(`navigator.locks.request`)를 지원하는지 확인한다.
 * @returns Web Locks 지원 여부
 */
function hasCrossTabAuthLockSupport(): boolean {
  if (typeof navigator === "undefined" || !("locks" in navigator)) {
    return false
  }

  const locks = (navigator as unknown as { locks?: BrowserLockManagerLike })
    .locks
  return Boolean(locks && typeof locks.request === "function")
}

/**
 * 로그인·로그아웃·회원탈퇴처럼 쿠키 주체를 변경하는 수명주기 작업을 `Lifecycle(배타) -> Refresh(배타)` 고정 잠금 순서로 직렬화해 실행한다.
 * 이를 통해 진행 중인 쓰기·재시도뿐 아니라 자동 토큰 재발급(`POST /api/auth/refresh`)과도 `Set-Cookie`가 절대 겹치지 않게 한다.
 * @param callback 배타 잠금 내부에서 실행할 수명주기 작업
 * @returns 작업 결과
 */
async function withCrossTabExclusiveAuthLock<T>(
  callback: () => Promise<T>
): Promise<T> {
  if (!hasCrossTabAuthLockSupport()) {
    return callback()
  }

  const locks = (navigator as unknown as { locks: BrowserLockManagerLike }).locks
  return locks.request(
    CROSS_TAB_AUTH_LIFECYCLE_LOCK_NAME,
    { mode: "exclusive" },
    () =>
      locks.request(
        CROSS_TAB_AUTH_REFRESH_LOCK_NAME,
        { mode: "exclusive" },
        callback
      )
  )
}

/**
 * 멀티탭 동시 `POST /api/auth/refresh` 경합과 로그인·로그아웃 중 재발급 시작을 막기 위해 Refresh 전용 배타 잠금(`Refresh(배타)`) 안에서 콜백을 실행한다.
 * `ifAvailable: true`로 선행 탭과의 잠금 경합 여부(`contended`)를 판별해 전달하며, 잠금 획득 순서는 항상 `Lifecycle -> Refresh`이므로 교착이 발생하지 않는다.
 * @param callback Refresh 배타 잠금 내부에서 실행할 작업(`contended` 경합 여부 전달)
 * @returns 작업 결과
 */
async function withCrossTabRefreshAuthLock<T>(
  callback: (meta: { contended: boolean }) => Promise<T>
): Promise<T> {
  if (!hasCrossTabAuthLockSupport()) {
    return callback({ contended: false })
  }

  const locks = (navigator as unknown as { locks: BrowserLockManagerLike }).locks
  let immediateOutcome: { acquired: true; value: T } | { acquired: false } = {
    acquired: false,
  }

  await locks.request(
    CROSS_TAB_AUTH_REFRESH_LOCK_NAME,
    { ifAvailable: true, mode: "exclusive" },
    async (lock) => {
      if (!lock) {
        return
      }
      const value = await callback({ contended: false })
      immediateOutcome = { acquired: true, value }
    }
  )

  if (immediateOutcome.acquired) {
    return (immediateOutcome as { acquired: true; value: T }).value
  }

  return locks.request(
    CROSS_TAB_AUTH_REFRESH_LOCK_NAME,
    { mode: "exclusive" },
    () => callback({ contended: true })
  )
}

/**
 * 현재 탭 단위 참조 횟수(`activeSharedLockLeaseCount`)로 단일 Web Locks 공유 잠금(`Lifecycle(공유)`)을 유지하며 콜백을 실행한다.
 * 중첩 호출 시에도 `navigator.locks.request`를 중복 요청하지 않아 배타 잠금 대기열과의 FIFO 교착을 방지하며,
 * Web Locks 미지원 환경에서는 잠금 없는 소유자 검증·쓰기 전송을 허용하지 않고 `401`로 차단한다.
 * @param callback 공유 잠금 내부에서 실행할 검증·쓰기 작업
 * @returns 작업 결과
 */
async function withCrossTabSharedAuthLock<T>(
  callback: () => Promise<T>
): Promise<T> {
  if (!hasCrossTabAuthLockSupport()) {
    throw new ApiError(
      "세션 동기화 잠금을 사용할 수 없는 환경이어서 요청을 중단했습니다. 다시 시도해 주세요.",
      401,
      undefined,
      authErrorCodes.authRequired
    )
  }

  activeSharedLockLeaseCount += 1

  if (activeSharedLockLeaseCount === 1) {
    let markAcquired!: () => void
    let markFailed!: (error: unknown) => void
    tabSharedLockReadyPromise = new Promise<void>((resolve, reject) => {
      markAcquired = resolve
      markFailed = reject
    })

    const locks = (navigator as unknown as { locks: BrowserLockManagerLike })
      .locks
    void locks
      .request(
        CROSS_TAB_AUTH_LIFECYCLE_LOCK_NAME,
        { mode: "shared" },
        () => {
          markAcquired()
          return new Promise<void>((resolveRelease) => {
            if (activeSharedLockLeaseCount === 0) {
              resolveRelease()
              return
            }
            releaseTabSharedLock = resolveRelease
          })
        }
      )
      .catch((lockError) => {
        markFailed(lockError)
      })
  }

  const readyPromise = tabSharedLockReadyPromise

  try {
    await readyPromise
    return await callback()
  } finally {
    activeSharedLockLeaseCount = Math.max(0, activeSharedLockLeaseCount - 1)
    if (activeSharedLockLeaseCount === 0) {
      verifiedActorForCurrentSharedLease = null
      const release = releaseTabSharedLock
      releaseTabSharedLock = null
      tabSharedLockReadyPromise = null
      release?.()
    }
  }
}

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
    settleAllRemoteRefreshTrackers({ outcome: "aborted" })
    browserAuthEpoch += 1
    completedBrowserRefreshSeq = 0
    knownBrowserActorId = null
    activeSharedLockLeaseCount = 0
    verifiedActorForCurrentSharedLease = null
    mountedScreenOwners.clear()
    tabSharedLockReadyPromise = null
    const staleRelease = releaseTabSharedLock
    releaseTabSharedLock = null
    staleRelease?.()

    registerCrossTabAuthSyncHandler({
      onCrossTabMessage(message) {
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

        if (message.type === "cleared") {
          advanceBrowserAuthEpochAndAbortRefresh({
            broadcast: false,
            nextActorId: null,
          })
          return
        }

        if (message.type === "refresh-start") {
          registerRemoteRefreshTrackerForTab(message.tabId)
          return
        }

        if (message.type === "refresh-succeeded") {
          const matchingTracker = remoteRefreshTrackers.get(message.tabId)
          if (
            !matchingTracker ||
            matchingTracker.epochAtStart !== browserAuthEpoch
          ) {
            settleRemoteRefreshTrackerForTab(message.tabId, {
              outcome: "aborted",
            })
            return
          }

          if (
            message.actorId !== null &&
            knownBrowserActorId !== null &&
            message.actorId !== knownBrowserActorId
          ) {
            advanceBrowserAuthEpochAndAbortRefresh({
              broadcast: false,
              nextActorId: message.actorId,
            })
            notifyAuthSessionAuthenticated({
              actorId: message.actorId,
              broadcast: false,
            })
            return
          }

          if (message.actorId !== null) {
            knownBrowserActorId = message.actorId
          }
          completedBrowserRefreshSeq += 1
          settleRemoteRefreshTrackerForTab(message.tabId, {
            actorId: message.actorId,
            outcome: "succeeded",
          })
          return
        }

        if (message.type === "refresh-failed") {
          settleRemoteRefreshTrackerForTab(message.tabId, {
            outcome: "failed",
            status: message.status,
          })
        }
      },
      onLocalEvent(event) {
        if (
          event.type === "authenticated" &&
          typeof event.actorId === "number"
        ) {
          knownBrowserActorId = event.actorId
        }
      },
    })
  }

  return true
}

/**
 * 현재 브라우저 세션에서 성공적으로 완료된 Access Token 재발급 누적 시퀀스를 반환한다.
 * SSR 환경에서는 항상 `0`을 반환한다.
 * @returns 브라우저 토큰 재발급 완료 시퀀스 번호
 */
export function getBrowserRefreshSequence(): number {
  if (!isBrowserRuntime()) {
    return 0
  }

  return completedBrowserRefreshSeq
}

/**
 * SSR 초기 props 등으로 이미 확인된 현재 화면의 소유 사용자 ID를 브라우저 메모리에 초기 등록한다.
 * 이미 사용자 ID가 기록된 상태에서는 덮어쓰지 않으며, SSR 환경에서는 아무 동작도 하지 않는다.
 * @param userId 화면 렌더링 시 확인된 양수 사용자 ID
 */
export function seedBrowserAuthActor(userId: number | null | undefined): void {
  if (
    !isBrowserRuntime() ||
    knownBrowserActorId !== null ||
    typeof userId !== "number" ||
    !Number.isSafeInteger(userId) ||
    userId <= 0
  ) {
    return
  }

  knownBrowserActorId = userId
}

/**
 * 현재 마운트된 보호 화면(마이페이지·프로젝트 에디터 등)의 소유 사용자 ID를 등록하고 언마운트 해제 함수를 반환한다.
 * 등록된 동안 발생하는 모든 상태 변경 API 요청(첫 전송 포함)은 해당 소유자와 현재 쿠키 주체가 일치할 때만 전송된다.
 * @param userId 마운트된 화면을 소유한 양의 안전 정수 사용자 ID
 * @returns 등록 해제 콜백
 */
export function registerMountedScreenOwner(
  userId: number | null | undefined
): () => void {
  if (!isBrowserRuntime() || userId === null || userId === undefined) {
    return () => {}
  }

  const registrationId = nextMountedScreenOwnerRegistrationId
  nextMountedScreenOwnerRegistrationId += 1

  if (
    typeof userId !== "number" ||
    !Number.isSafeInteger(userId) ||
    userId <= 0
  ) {
    // 안전 정수 범위를 벗어난 소유자 ID는 반올림 충돌 위험이 있으므로 검증 생략(fail-open) 대신 차단 상태('unsafe')로 등록한다.
    mountedScreenOwners.set(registrationId, "unsafe")
    return () => {
      mountedScreenOwners.delete(registrationId)
    }
  }

  seedBrowserAuthActor(userId)
  mountedScreenOwners.set(registrationId, userId)

  return () => {
    mountedScreenOwners.delete(registrationId)
  }
}

/**
 * 현재 마운트된 화면 소유자 등록 목록에서 요구되는 단일 소유자 ID를 조회한다.
 * 서로 다른 두 소유자가 동시에 등록되었거나 안전 정수 범위 밖 소유자가 등록된 경우 `'conflict'`를 반환한다.
 * @returns 단일 소유자 ID, 미등록(`null`), 또는 충돌/비안전(`'conflict'`)
 */
function resolveActiveMountedScreenOwner(): number | null | "conflict" {
  if (!isBrowserRuntime() || mountedScreenOwners.size === 0) {
    return null
  }

  const distinctOwners = new Set<number>()
  for (const owner of mountedScreenOwners.values()) {
    if (owner === "unsafe") {
      return "conflict"
    }
    distinctOwners.add(owner)
  }

  if (distinctOwners.size > 1) {
    return "conflict"
  }

  return [...distinctOwners][0] ?? null
}

/**
 * 학교 이메일 인증 경로(`/api/auth/email/*?userId=...`)처럼 URL 쿼리에 대상 사용자 ID가 명시된 요청에서 소유자 ID를 추출한다.
 * @param path 원본 API 요청 경로
 * @param pathname 정규화된 pathname
 * @returns 양의 안전 정수 사용자 ID, 미지정(`null`), 또는 비안전/무효 값(`'conflict'`)
 */
function extractExplicitQueryActorOwner(
  path: `/${string}`,
  pathname: string
): number | null | "conflict" {
  if (!pathname.startsWith("/api/auth/email/")) {
    return null
  }

  const url = new URL(path, "https://campus-polio.local")
  if (!url.searchParams.has("userId")) {
    return null
  }

  const rawUserId = url.searchParams.get("userId")?.trim() ?? ""
  if (!/^\d+$/.test(rawUserId)) {
    return "conflict"
  }

  const parsedUserId = Number(rawUserId)
  if (!Number.isSafeInteger(parsedUserId) || parsedUserId <= 0) {
    return "conflict"
  }

  return parsedUserId
}

/**
 * 공유 잠금(`Lifecycle(공유)`) 내부에서 현재 브라우저 쿠키의 실제 소유자가 `expectedActorId`와 동일한지 검증한다.
 * 동일 잠금 임대 동안 이미 검증이 끝난 경우에는 중복 `/api/users/me` 호출을 생략한다.
 * @param expectedActorId 기대하는 양수 사용자 ID
 * @param signal 선택적 요청 취소 신호
 */
async function ensureCookieActorMatchesInsideSharedLease(
  expectedActorId: number,
  signal?: AbortSignal | null
): Promise<void> {
  await flushPendingCrossTabMessages()

  if (signal?.aborted) {
    throw createAbortError(signal)
  }

  if (knownBrowserActorId !== null && knownBrowserActorId !== expectedActorId) {
    throw new ApiError(
      "로그인 계정이 변경되었습니다. 다시 로그인해 주세요.",
      401,
      undefined,
      authErrorCodes.authRequired
    )
  }

  if (
    activeSharedLockLeaseCount > 0 &&
    verifiedActorForCurrentSharedLease !== null &&
    verifiedActorForCurrentSharedLease.actorId === expectedActorId &&
    verifiedActorForCurrentSharedLease.epoch === browserAuthEpoch
  ) {
    return
  }

  const epochBeforeMeCheck = browserAuthEpoch
  const meResponse = await apiRequest<unknown>("/api/users/me", {
    cache: "no-store",
    method: "GET",
    signal,
  })
  const liveActorId = extractActorIdFromData(meResponse.data)

  if (liveActorId !== expectedActorId) {
    if (liveActorId !== null && browserAuthEpoch === epochBeforeMeCheck) {
      advanceBrowserAuthEpochAndAbortRefresh({
        broadcast: false,
        nextActorId: liveActorId,
      })
      notifyAuthSessionAuthenticated({
        actorId: liveActorId,
        broadcast: false,
      })
    }

    throw new ApiError(
      "로그인 계정이 변경되었습니다. 다시 로그인해 주세요.",
      401,
      undefined,
      authErrorCodes.authRequired
    )
  }

  if (activeSharedLockLeaseCount > 0) {
    verifiedActorForCurrentSharedLease = {
      actorId: liveActorId,
      epoch: browserAuthEpoch,
    }
  }
}

/**
 * 화면 초기 렌더링 시 확인된 소유 사용자 ID(`expectedActorId`)와 현재 브라우저 쿠키 주체가 일치하는지 검증하고,
 * 동일한 교차 탭 공유 잠금(`Lifecycle(공유)`)을 유지한 채 후속 쓰기 작업(`action`)까지 원자적으로 실행한다.
 * @param expectedActorId 편집 화면을 소유한 양수 사용자 ID (`undefined`/`null`이면 잠금 검증 없이 실행)
 * @param action 소유자 일치 확인 직후 같은 공유 잠금 안에서 실행할 쓰기 작업
 * @returns 작업 반환값
 */
export async function runWithVerifiedBrowserSessionActor<T>(
  expectedActorId: number | null | undefined,
  action: () => Promise<T>
): Promise<T> {
  if (
    !isBrowserRuntime() ||
    expectedActorId === null ||
    expectedActorId === undefined
  ) {
    return action()
  }

  if (
    typeof expectedActorId !== "number" ||
    !Number.isSafeInteger(expectedActorId) ||
    expectedActorId <= 0
  ) {
    throw new ApiError(
      "세션 사용자 식별자를 안전하게 검증할 수 없어 요청을 중단했습니다.",
      401,
      undefined,
      authErrorCodes.authRequired
    )
  }

  if (knownBrowserActorId !== null && knownBrowserActorId !== expectedActorId) {
    throw new ApiError(
      "로그인 계정이 변경되었습니다. 다시 로그인해 주세요.",
      401,
      undefined,
      authErrorCodes.authRequired
    )
  }

  return withCrossTabSharedAuthLock(async () => {
    await ensureCookieActorMatchesInsideSharedLease(expectedActorId)
    return action()
  })
}

/**
 * 화면을 처음 렌더링할 때 확인된 소유 사용자 ID(`expectedActorId`)와 현재 브라우저 쿠키 세션의 실제 사용자 ID가 일치하는지 검증한다.
 * @param expectedActorId 현재 편집 화면을 소유한 양수 사용자 ID
 */
export async function verifyActiveBrowserSessionActor(
  expectedActorId: number
): Promise<void> {
  await runWithVerifiedBrowserSessionActor(expectedActorId, async () => {})
}

/**
 * 요청 메서드가 서버 상태를 변경하지 않는 읽기 전용 메서드(`GET`, `HEAD`)인지 확인한다.
 * @param method HTTP 메서드 문자열
 * @returns 읽기 전용 메서드 여부
 */
function isSafeReadOnlyMethod(method: string | undefined): boolean {
  const normalizedMethod = (method ?? "GET").toUpperCase()
  return normalizedMethod === "GET" || normalizedMethod === "HEAD"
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
    Number.isSafeInteger(data.id) &&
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
 * Server Action 대기 중 요청이 취소되거나 더 최신 인증 세대 변경이 시작된 경우 늦게 도착한 세션 쿠키 반영을 차단한다.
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
  verifiedActorForCurrentSharedLease = null

  if (options && "nextActorId" in options) {
    knownBrowserActorId = options.nextActorId ?? null
  } else {
    knownBrowserActorId = null
  }

  const controller = activeBrowserRefreshAbortController
  activeBrowserRefreshAbortController = null
  activeBrowserRefreshPromise = null
  controller?.abort()
  settleAllRemoteRefreshTrackers({ outcome: "aborted" })

  if (options?.broadcast) {
    broadcastCrossTabAuthSync({ type: "lifecycle-start" })
  }
}

/**
 * 로그인·로그아웃·회원탈퇴 요청이 최신 세대에서 성공했을 때 브라우저 인증 세션 세대와 멀티탭 구독 상태를 동기화한다.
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
      if (knownBrowserActorId !== null && knownBrowserActorId !== actorId) {
        advanceBrowserAuthEpochAndAbortRefresh({
          broadcast: false,
          nextActorId: actorId,
        })
        notifyAuthSessionAuthenticated({
          actorId,
          broadcast: false,
        })
        return
      }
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
 * `POST /api/auth/refresh` 전용 요청을 수행하고 OpenAPI 명세(`ApiResponseLoginResponse`)가 허용하는 모든 정상 2xx 응답을 수용한다.
 * 응답 본문에 `data.id`(`int64` 정수)가 있으면 즉시 반환하고, `success`/`data`/`id`가 생략된 유효 응답이면 `null`을 반환해 후속 `/api/users/me` 조회로 보완한다.
 * @param signal 세션 전환 시 재발급 요청 자체를 중단하기 위한 내부 `AbortSignal`
 * @returns 응답에 포함된 사용자 ID 또는 생략 시 `null`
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
        200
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
  if (
    response.ok &&
    (!isRecord(rawPayload) ||
      ("success" in rawPayload && typeof rawPayload.success !== "boolean"))
  ) {
    throw new ApiError("서버 응답 형식이 올바르지 않습니다.", response.status)
  }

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

  if (!apiResponse) {
    throw new ApiError("서버 응답 형식이 올바르지 않습니다.", response.status)
  }

  return (
    extractActorIdFromData(apiResponse.data) ??
    extractActorIdFromData(rawPayload)
  )
}

/**
 * 발생한 오류가 브라우저에서 자동 Access Token 재발급을 수행할 조건을 충족하는지 판별한다.
 * 인증 세션 수명주기 요청(`login`·`logout`·회원탈퇴 `DELETE /api/users/me`)은 자동 재발급에서 제외하며,
 * 상태 변경 요청(`POST`, `PATCH`, `PUT`, `DELETE`)은 요청 시작 당시 확인된 사용자 ID(`actorIdAtStart`)가 있어야만 재발급 대상이 된다.
 * @param pathname 정규화된 API pathname
 * @param lifecycleAction 인증 수명주기 변경 동작 여부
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
  if (!isBrowserRuntime()) {
    return false
  }

  if (lifecycleAction !== null) {
    return false
  }

  if (browserAuthEpoch !== requestEpochAtStart) {
    return false
  }

  if (!isSafeReadOnlyMethod(init.method)) {
    if (actorIdAtStart === null || !hasCrossTabAuthLockSupport()) {
      return false
    }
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
 * 브라우저에서 Single-flight 및 탭별 `tabId` 추적 방식으로 `POST /api/auth/refresh`를 실행한다.
 * 다른 탭들이 이미 재발급 중이면 어느 한 탭의 성공 신호라도 도착할 때까지 기다리고,
 * 동시 전송 경합으로 Refresh Token 회전 401이 발생하더라도 진행 중인 상대 탭이 성공하면 세션 만료로 처리하지 않고 복구한다.
 * @param expectedActorId 원본 요청 시작 시점에 확인되어 있던 세션 사용자 ID
 * @returns 토큰 재발급 완료 Promise
 */
function refreshBrowserAccessToken(
  expectedActorId: number | null = null
): Promise<void> {
  if (activeBrowserRefreshPromise) {
    return activeBrowserRefreshPromise
  }

  const refreshEpoch = browserAuthEpoch
  const refreshSeqBeforeLocalCall = completedBrowserRefreshSeq
  const actorBeforeRefresh = knownBrowserActorId ?? expectedActorId
  const refreshAbortController = new AbortController()
  activeBrowserRefreshAbortController = refreshAbortController

  const refreshTask = withCrossTabRefreshAuthLock(async ({ contended }) => {
    await flushPendingCrossTabMessages()

    if (
      !isBrowserRuntime() ||
      refreshEpoch !== browserAuthEpoch ||
      refreshAbortController.signal.aborted
    ) {
      throw createAbortError(refreshAbortController.signal)
    }

    if (completedBrowserRefreshSeq > refreshSeqBeforeLocalCall) {
      return
    }

    if (remoteRefreshTrackers.size > 0) {
      const peerBeforeStart = await waitForAnyPeerRefreshSuccess()
      if (!isBrowserRuntime() || refreshEpoch !== browserAuthEpoch) {
        return
      }
      if (peerBeforeStart.outcome === "succeeded") {
        return
      }
      if (peerBeforeStart.outcome === "failed" && peerBeforeStart.status === 401) {
        throw new ApiError("로그인이 만료되었습니다.", 401)
      }
    }

    if (contended && completedBrowserRefreshSeq === refreshSeqBeforeLocalCall) {
      // 선행 탭이 Refresh 잠금을 해제한 직후 BroadcastChannel이 없거나 지연된 경우 실제 쿠키 갱신 여부를 확인해 중복 Refresh를 방지한다.
      try {
        const probedMe = await executeSingleApiRequest<unknown>(
          "/api/users/me",
          {
            cache: "no-store",
            method: "GET",
            signal: refreshAbortController.signal,
          }
        )
        const probedActorId = extractActorIdFromData(probedMe.data)
        if (!isBrowserRuntime() || refreshEpoch !== browserAuthEpoch) {
          return
        }
        if (probedActorId === null) {
          throw new ApiError("서버 응답 형식이 올바르지 않습니다.", 200)
        }
        if (
          actorBeforeRefresh !== null &&
          probedActorId !== actorBeforeRefresh
        ) {
          browserAuthEpoch += 1
          completedBrowserRefreshSeq = 0
          knownBrowserActorId = probedActorId
          verifiedActorForCurrentSharedLease = null
          notifyAuthSessionAuthenticated({
            actorId: probedActorId,
            broadcast: false,
          })
          return
        }
        knownBrowserActorId = probedActorId
        completedBrowserRefreshSeq += 1
        return
      } catch (probedError) {
        if (refreshAbortController.signal.aborted) {
          throw createAbortError(refreshAbortController.signal)
        }

        if (probedError instanceof ApiError && probedError.status === 401) {
          // 선행 탭이 유효한 Access Token 쿠키를 남기지 못한 모든 401(ACCESS_TOKEN_EXPIRED, Max-Age 만료 후 AUTH_REQUIRED 등)에서는
          // 아직 Refresh Token 상태를 확인하기 전이므로 session-expired를 발행하지 않고 실제 POST /api/auth/refresh로 진행한다.
        } else {
          throw probedError
        }
      }
    }

    broadcastCrossTabAuthSync({ type: "refresh-start" })
    let didRefreshEndpointReturn401 = false

    try {
      let refreshedActorId: number | null
      try {
        refreshedActorId = await executeBrowserRefreshRequest(
          refreshAbortController.signal
        )
      } catch (refreshHttpError) {
        if (
          refreshHttpError instanceof ApiError &&
          refreshHttpError.status === 401
        ) {
          didRefreshEndpointReturn401 = true
        }
        throw refreshHttpError
      }

      if (!isBrowserRuntime() || refreshEpoch !== browserAuthEpoch) {
        return
      }

      if (refreshedActorId === null) {
        let fallbackMe: ApiResponse<unknown>
        try {
          fallbackMe = await executeSingleApiRequest<unknown>(authApiPaths.me, {
            cache: "no-store",
            method: "GET",
            signal: refreshAbortController.signal,
          })
        } catch (fallbackMeError) {
          if (
            fallbackMeError instanceof ApiError &&
            fallbackMeError.status === 401
          ) {
            throw new ApiError(
              "인증 정보를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.",
              502
            )
          }
          throw fallbackMeError
        }
        if (!isBrowserRuntime() || refreshEpoch !== browserAuthEpoch) {
          return
        }
        refreshedActorId = extractActorIdFromData(fallbackMe.data)
      }

      if (
        refreshedActorId !== null &&
        actorBeforeRefresh !== null &&
        refreshedActorId !== actorBeforeRefresh
      ) {
        browserAuthEpoch += 1
        completedBrowserRefreshSeq = 0
        knownBrowserActorId = refreshedActorId
        verifiedActorForCurrentSharedLease = null
        broadcastCrossTabAuthSync({
          actorId: refreshedActorId,
          type: "refresh-succeeded",
        })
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
      broadcastCrossTabAuthSync({
        actorId: refreshedActorId,
        type: "refresh-succeeded",
      })
    } catch (refreshError) {
      if (
        isBrowserRuntime() &&
        refreshEpoch === browserAuthEpoch &&
        !refreshAbortController.signal.aborted &&
        didRefreshEndpointReturn401
      ) {
        await flushPendingCrossTabMessages()

        if (completedBrowserRefreshSeq > refreshSeqBeforeLocalCall) {
          return
        }

        if (remoteRefreshTrackers.size > 0) {
          const peerResult = await waitForAnyPeerRefreshSuccess()
          if (
            isBrowserRuntime() &&
            refreshEpoch === browserAuthEpoch &&
            peerResult.outcome === "succeeded"
          ) {
            return
          }
        }

        if (
          isBrowserRuntime() &&
          refreshEpoch === browserAuthEpoch &&
          completedBrowserRefreshSeq === refreshSeqBeforeLocalCall
        ) {
          browserAuthEpoch += 1
          completedBrowserRefreshSeq = 0
          knownBrowserActorId = null
          verifiedActorForCurrentSharedLease = null
          broadcastCrossTabAuthSync({ status: 401, type: "refresh-failed" })
          notifyAuthSessionCleared("session-expired", { broadcast: true })
        }
      } else if (
        isBrowserRuntime() &&
        refreshEpoch === browserAuthEpoch &&
        !refreshAbortController.signal.aborted
      ) {
        broadcastCrossTabAuthSync({
          status: refreshError instanceof ApiError ? refreshError.status : null,
          type: "refresh-failed",
        })
      }

      throw refreshError
    }
  }).finally(() => {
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
 * 요청 도중 인증 세대(`browserAuthEpoch`)가 바뀐 경우 추가 네트워크 호출 없이 이전 세대의 응답 반환을 즉시 차단한다.
 * 로그아웃·세션 만료로 사용자 세션이 비워진 경우 `401`을, 다른 계정으로 전환된 경우 `409`를 던져 이전/타 계정 데이터 혼입과 3회 전송을 동시에 방지한다.
 * @param pathname 정규화된 pathname
 * @param method HTTP 메서드
 * @param response 완료된 응답
 * @param requestEpochAtStart 요청 시작 시점 세대 번호
 * @returns 현재 세대와 일치할 때의 응답
 */
function ensureResponseMatchesStartEpoch<TData>(
  pathname: string,
  method: string | undefined,
  response: ApiResponse<TData>,
  requestEpochAtStart: number
): ApiResponse<TData> {
  if (!isBrowserRuntime()) {
    return response
  }

  if (browserAuthEpoch === requestEpochAtStart) {
    recordKnownActorFromUserQuery(
      pathname,
      method,
      response.data,
      requestEpochAtStart
    )
    return response
  }

  if (knownBrowserActorId === null) {
    throw new ApiError(
      "로그인이 필요합니다.",
      401,
      undefined,
      authErrorCodes.authRequired
    )
  }

  throw new ApiError(
    "로그인 계정이 변경되었습니다. 다시 확인해 주세요.",
    409
  )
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
  const pathname = extractApiPathname(path)
  const lifecycleAction = browserRuntime
    ? getBrowserAuthLifecycleAction(pathname, init.method)
    : null

  if (lifecycleAction) {
    if (init.signal?.aborted) {
      throw createAbortError(init.signal)
    }

    let withdrawCallEpoch: number | null = null
    let withdrawExpectedOwnerAtCall: number | null = null

    if (lifecycleAction === "withdraw") {
      if (!hasCrossTabAuthLockSupport()) {
        throw new ApiError(
          "세션 동기화 잠금을 사용할 수 없는 환경이어서 요청을 중단했습니다. 다시 시도해 주세요.",
          401,
          undefined,
          authErrorCodes.authRequired
        )
      }

      const mountedAtCall = resolveActiveMountedScreenOwner()
      if (mountedAtCall === "conflict") {
        throw new ApiError(
          "로그인 계정이 변경되었습니다. 다시 로그인해 주세요.",
          401,
          undefined,
          authErrorCodes.authRequired
        )
      }

      const expectedAtCall =
        typeof mountedAtCall === "number" ? mountedAtCall : knownBrowserActorId
      if (
        expectedAtCall === null ||
        (knownBrowserActorId !== null && knownBrowserActorId !== expectedAtCall)
      ) {
        throw new ApiError(
          "로그인 계정이 변경되었습니다. 다시 로그인해 주세요.",
          401,
          undefined,
          authErrorCodes.authRequired
        )
      }

      withdrawCallEpoch = browserAuthEpoch
      withdrawExpectedOwnerAtCall = expectedAtCall
    }

    // 잠금 대기 중 진행 중이던 로컬 Refresh가 Refresh 잠금을 붙잡지 않도록 신호만 즉시 취소하고,
    // 세대 증가와 완료 알림은 배타 잠금을 실제로 획득한 작업 내부에서만 순서대로 수행한다.
    activeBrowserRefreshAbortController?.abort()
    return withCrossTabExclusiveAuthLock(async () => {
      if (init.signal?.aborted) {
        throw createAbortError(init.signal)
      }

      const previousActorId = knownBrowserActorId

      if (lifecycleAction === "withdraw") {
        await flushPendingCrossTabMessages()

        if (init.signal?.aborted) {
          throw createAbortError(init.signal)
        }

        const mountedWithdrawOwner = resolveActiveMountedScreenOwner()
        if (
          mountedWithdrawOwner === "conflict" ||
          withdrawExpectedOwnerAtCall === null ||
          browserAuthEpoch !== withdrawCallEpoch ||
          (typeof mountedWithdrawOwner === "number" &&
            mountedWithdrawOwner !== withdrawExpectedOwnerAtCall) ||
          (knownBrowserActorId !== null &&
            knownBrowserActorId !== withdrawExpectedOwnerAtCall)
        ) {
          throw new ApiError(
            "로그인 계정이 변경되었습니다. 다시 로그인해 주세요.",
            401,
            undefined,
            authErrorCodes.authRequired
          )
        }

        const liveMeBeforeWithdraw = await executeSingleApiRequest<unknown>(
          "/api/users/me",
          {
            cache: "no-store",
            method: "GET",
            signal: init.signal,
          }
        )
        const liveWithdrawActorId = extractActorIdFromData(
          liveMeBeforeWithdraw.data
        )
        if (liveWithdrawActorId === null) {
          throw new ApiError("서버 응답 형식이 올바르지 않습니다.", 200)
        }

        if (
          browserAuthEpoch !== withdrawCallEpoch ||
          liveWithdrawActorId !== withdrawExpectedOwnerAtCall
        ) {
          advanceBrowserAuthEpochAndAbortRefresh({
            broadcast: false,
            nextActorId: liveWithdrawActorId,
          })
          notifyAuthSessionAuthenticated({
            actorId: liveWithdrawActorId,
            broadcast: false,
          })
          throw new ApiError(
            "로그인 계정이 변경되었습니다. 다시 로그인해 주세요.",
            401,
            undefined,
            authErrorCodes.authRequired
          )
        }
      }

      verifiedActorForCurrentSharedLease = null
      advanceBrowserAuthEpochAndAbortRefresh({ broadcast: true })

      try {
        const response = await executeSingleApiRequest<TData>(path, init)
        let lifecyclePayload: unknown = response.data
        if (
          lifecycleAction === "login" &&
          extractActorIdFromData(lifecyclePayload) === null
        ) {
          try {
            const loginMe = await executeSingleApiRequest<unknown>(
              authApiPaths.me,
              {
                cache: "no-store",
                method: "GET",
                signal: init.signal,
              }
            )
            lifecyclePayload = loginMe.data
          } catch {
            // 보조 조회 실패 시에도 로그인 자체의 성공 응답은 유지한다.
          }
        }
        completeBrowserAuthLifecycleMutation(lifecycleAction, lifecyclePayload)
        return response
      } catch (lifecycleError) {
        if (
          !(lifecycleError instanceof ApiError && lifecycleError.status === 401) &&
          knownBrowserActorId === null &&
          previousActorId !== null
        ) {
          knownBrowserActorId = previousActorId
        }
        throw lifecycleError
      }
    })
  }

  const mountedOwner = browserRuntime ? resolveActiveMountedScreenOwner() : null
  const explicitQueryOwner = browserRuntime
    ? extractExplicitQueryActorOwner(path, pathname)
    : null
  const hasOwnerConflict =
    mountedOwner === "conflict" ||
    explicitQueryOwner === "conflict" ||
    (typeof mountedOwner === "number" &&
      typeof explicitQueryOwner === "number" &&
      mountedOwner !== explicitQueryOwner)

  if (
    hasOwnerConflict &&
    !isSafeReadOnlyMethod(init.method) &&
    !isRefreshExcludedAuthPathname(pathname)
  ) {
    throw new ApiError(
      "로그인 계정이 변경되었습니다. 다시 로그인해 주세요.",
      401,
      undefined,
      authErrorCodes.authRequired
    )
  }

  const boundOwnerId =
    typeof explicitQueryOwner === "number"
      ? explicitQueryOwner
      : typeof mountedOwner === "number"
        ? mountedOwner
        : null
  const actorIdAtStart = browserRuntime
    ? (boundOwnerId ?? knownBrowserActorId)
    : null
  const requiresInitialOwnerVerification =
    browserRuntime &&
    boundOwnerId !== null &&
    !isSafeReadOnlyMethod(init.method) &&
    !isRefreshExcludedAuthPathname(pathname)

  let requestEpochAtStart = browserRuntime ? browserAuthEpoch : 0
  let refreshSeqAtStart = browserRuntime ? completedBrowserRefreshSeq : 0

  try {
    const response = requiresInitialOwnerVerification
      ? await withCrossTabSharedAuthLock(async () => {
          await ensureCookieActorMatchesInsideSharedLease(
            boundOwnerId,
            init.signal
          )
          requestEpochAtStart = browserAuthEpoch
          refreshSeqAtStart = completedBrowserRefreshSeq
          return executeSingleApiRequest<TData>(path, init)
        })
      : await executeSingleApiRequest<TData>(path, init)

    return ensureResponseMatchesStartEpoch(
      pathname,
      init.method,
      response,
      requestEpochAtStart
    )
  } catch (initialError) {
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

    const needsFreshTokenRefresh =
      activeBrowserRefreshPromise !== null ||
      completedBrowserRefreshSeq === refreshSeqAtStart

    if (needsFreshTokenRefresh) {
      try {
        await waitForPromiseWithAbort(
          refreshBrowserAccessToken(actorIdAtStart),
          init.signal
        )
      } catch (refreshError) {
        if (init.signal?.aborted) {
          throw createAbortError(init.signal)
        }

        if (refreshError instanceof ApiError) {
          throw refreshError
        }

        if (
          browserAuthEpoch !== requestEpochAtStart ||
          (refreshError instanceof Error && refreshError.name === "AbortError")
        ) {
          throw initialError
        }

        throw refreshError
      }
    }

    if (init.signal?.aborted) {
      throw createAbortError(init.signal)
    }

    const executeVerifiedRetry = async (): Promise<ApiResponse<TData>> => {
      if (!isSafeReadOnlyMethod(init.method)) {
        await flushPendingCrossTabMessages()
      }

      if (init.signal?.aborted) {
        throw createAbortError(init.signal)
      }

      if (browserAuthEpoch !== requestEpochAtStart) {
        throw initialError
      }

      if (
        !isSafeReadOnlyMethod(init.method) &&
        (actorIdAtStart === null || knownBrowserActorId !== actorIdAtStart)
      ) {
        throw initialError
      }

      if (!isSafeReadOnlyMethod(init.method)) {
        let liveMeResponse: ApiResponse<unknown>
        try {
          liveMeResponse = await executeSingleApiRequest<unknown>(
            "/api/users/me",
            {
              cache: "no-store",
              method: "GET",
              signal: init.signal,
            }
          )
        } catch (meError) {
          if (init.signal?.aborted) {
            throw createAbortError(init.signal)
          }

          if (meError instanceof ApiError && meError.status === 401) {
            if (isBrowserRuntime() && browserAuthEpoch === requestEpochAtStart) {
              browserAuthEpoch += 1
              completedBrowserRefreshSeq = 0
              knownBrowserActorId = null
              verifiedActorForCurrentSharedLease = null
            }
            throw initialError
          }

          throw meError
        }

        const liveCookieActorId = extractActorIdFromData(liveMeResponse.data)
        if (liveCookieActorId === null) {
          throw new ApiError("서버 응답 형식이 올바르지 않습니다.", 200)
        }

        if (liveCookieActorId !== actorIdAtStart) {
          if (isBrowserRuntime() && browserAuthEpoch === requestEpochAtStart) {
            browserAuthEpoch += 1
            completedBrowserRefreshSeq = 0
            knownBrowserActorId = liveCookieActorId
            notifyAuthSessionAuthenticated({
              actorId: liveCookieActorId,
              broadcast: false,
            })
          }
          throw initialError
        }

        if (init.signal?.aborted) {
          throw createAbortError(init.signal)
        }

        if (browserAuthEpoch !== requestEpochAtStart) {
          throw initialError
        }
      }

      if (
        actorIdAtStart !== null &&
        knownBrowserActorId !== null &&
        actorIdAtStart !== knownBrowserActorId
      ) {
        throw initialError
      }

      return executeSingleApiRequest<TData>(path, init)
    }

    // 비-읽기 재시도는 반드시 Web Locks 공유 잠금 안에서 `/api/users/me` 확인과 재전송을 원자적으로 수행한다(미지원 환경은 잠금 없이 재전송 금지).
    const retriedResponse = isSafeReadOnlyMethod(init.method)
      ? await executeVerifiedRetry()
      : await withCrossTabSharedAuthLock(executeVerifiedRetry)

    return ensureResponseMatchesStartEpoch(
      pathname,
      init.method,
      retriedResponse,
      requestEpochAtStart
    )
  }
}
