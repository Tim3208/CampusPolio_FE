"use client"

import Link from "next/link"
import { usePathname, useRouter } from "next/navigation"
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"

import { getCurrentUser } from "@/entities/user"
import {
  ApiError,
  getBrowserRefreshSequence,
  registerMountedScreenOwner,
  seedBrowserAuthActor,
  subscribeAuthSession,
} from "@/shared/api"
import { appRoutes, getSafeNextPath, queryParams } from "@/shared/config"
import { Button } from "@/shared/ui/button"

export type MypageInitialSsrAuthState =
  | { status: "authenticated"; userId: number }
  | { status: "unauthenticated" }
  | { status: "unverified" }

type MypageAuthGateProps = {
  children: ReactNode
  initialSsrAuthState?: MypageInitialSsrAuthState
}

type GateState =
  | "checking"
  | "allowed"
  | "temporary-error"
  | "account-switched"

/**
 * 마이페이지 접근 전 브라우저 인증 상태를 확인하고 401과 일시 장애를 분리한다.
 * SSR에서 소유자 확인이 완료되지 않은 상태(`unauthenticated`/`unverified`)에서는 `router.refresh()`로 서버 소유자가 확정되기 전까지 기존 본문을 열지 않으며,
 * 소유자 기준 ID(`expectedOwnerIdRef`)를 영구 보존해 계정 전환·로그아웃 경합에서도 타 계정 본문이 노출되지 않게 한다.
 * @param props 인증 성공 후 보여줄 마이페이지 화면 및 SSR 초기 인증 상태
 * @returns 인증 확인 중 UI, 일시 오류/계정 변경 안내 UI, 또는 마이페이지 화면
 */
export function MypageAuthGate({
  children,
  initialSsrAuthState,
}: MypageAuthGateProps) {
  const pathname = usePathname()
  const router = useRouter()
  const ssrVerifiedUserId =
    initialSsrAuthState?.status === "authenticated"
      ? initialSsrAuthState.userId
      : null
  const isSsrUnverified =
    initialSsrAuthState !== undefined &&
    initialSsrAuthState.status !== "authenticated"

  const verifyRequestId = useRef(0)
  const gateStateRef = useRef<GateState>("checking")
  const expectedOwnerIdRef = useRef<number | null>(ssrVerifiedUserId)
  const registeredOwnerIdRef = useRef<number | null>(null)
  const unregisterOwnerRef = useRef<(() => void) | null>(null)
  const accountSwitchedLockedRef = useRef(false)
  const hasTriggeredInitialServerRefreshRef = useRef(false)
  const verifiedPathnameRef = useRef<string | null>(null)
  const pathnameRef = useRef(pathname)
  const isSsrUnverifiedRef = useRef(isSsrUnverified)
  const latestChildrenRef = useRef<ReactNode>(children)
  const hasSamePathSnapshotRef = useRef(false)
  const [committedOwnerId, setCommittedOwnerId] = useState<number | null>(
    ssrVerifiedUserId
  )
  const [verifiedPathname, setVerifiedPathname] = useState<string | null>(null)
  const [committedRouteSnapshot, setCommittedRouteSnapshot] = useState<{
    children: ReactNode
    pathname: string
  } | null>(null)
  const [gateState, setGateState] = useState<GateState>("checking")
  const [isSessionExpired, setIsSessionExpired] = useState(false)
  const [retryCount, setRetryCount] = useState(0)

  const hasRenderTimeSsrOwnerConflict =
    committedOwnerId !== null &&
    ssrVerifiedUserId !== null &&
    ssrVerifiedUserId !== committedOwnerId
  const canPreserveCommittedSamePathSnapshot =
    committedRouteSnapshot !== null &&
    committedRouteSnapshot.pathname === pathname

  /** 검증 완료된 현재 하위 라우트 경로를 ref와 상태에 동시에 기록한다. */
  const updateVerifiedPathname = useCallback((nextPathname: string | null) => {
    verifiedPathnameRef.current = nextPathname
    setVerifiedPathname(nextPathname)
    if (nextPathname === null) {
      hasSamePathSnapshotRef.current = false
      setCommittedRouteSnapshot(null)
    }
  }, [])

  useEffect(() => {
    latestChildrenRef.current = children
    hasSamePathSnapshotRef.current =
      committedRouteSnapshot !== null &&
      committedRouteSnapshot.pathname === pathname
  }, [children, committedRouteSnapshot, pathname])

  /** 현재 마이페이지 트리의 소유자 ID를 공통 API 클라이언트에 고정 등록해 하위 폼의 첫 쓰기 요청부터 보호한다. */
  const bindScreenOwner = useCallback((ownerId: number) => {
    if (registeredOwnerIdRef.current === ownerId) {
      return
    }
    unregisterOwnerRef.current?.()
    registeredOwnerIdRef.current = ownerId
    unregisterOwnerRef.current = registerMountedScreenOwner(ownerId)
  }, [])

  useEffect(() => {
    return () => {
      unregisterOwnerRef.current?.()
      unregisterOwnerRef.current = null
      registeredOwnerIdRef.current = null
    }
  }, [])

  /** 상태와 동기화된 ref를 함께 갱신해 비동기 구독 콜백이 최신 가드 상태를 읽게 한다. */
  const updateGateState = useCallback((nextState: GateState) => {
    gateStateRef.current = nextState
    setGateState(nextState)
  }, [])

  const getLoginRedirectHref = useCallback(() => {
    const nextPath = getSafeNextPath(pathname, appRoutes.mypage)
    const params = new URLSearchParams({
      [queryParams.next]: nextPath,
    })

    return `${appRoutes.login}?${params.toString()}`
  }, [pathname])

  useEffect(() => {
    pathnameRef.current = pathname
    isSsrUnverifiedRef.current = isSsrUnverified

    if (ssrVerifiedUserId !== null) {
      seedBrowserAuthActor(ssrVerifiedUserId)
      if (!accountSwitchedLockedRef.current) {
        if (expectedOwnerIdRef.current === null) {
          expectedOwnerIdRef.current = ssrVerifiedUserId
          bindScreenOwner(ssrVerifiedUserId)
        } else if (expectedOwnerIdRef.current !== ssrVerifiedUserId) {
          accountSwitchedLockedRef.current = true
          setIsSessionExpired(false)
          updateGateState("account-switched")
          return
        } else {
          bindScreenOwner(ssrVerifiedUserId)
        }
      }
    }

    const currentPathname = pathname
    const requestId = verifyRequestId.current + 1
    verifyRequestId.current = requestId

    /**
     * 현재 로그인 상태를 확인하고 401 인증 만료·비로그인일 때만 로그인 화면으로 이동한다.
     * SSR 소유자가 미확인된 경우에는 서버 재렌더링(`router.refresh()`)이 완료될 때까지 기존 `children`을 열지 않는다.
     */
    async function verifyUser() {
      if (accountSwitchedLockedRef.current) {
        return
      }

      const refreshSeqBefore = getBrowserRefreshSequence()

      try {
        const user = await getCurrentUser({ cache: "no-store" })

        if (
          verifyRequestId.current !== requestId ||
          accountSwitchedLockedRef.current
        ) {
          return
        }

        if (
          expectedOwnerIdRef.current !== null &&
          expectedOwnerIdRef.current !== user.id
        ) {
          accountSwitchedLockedRef.current = true
          setIsSessionExpired(false)
          updateGateState("account-switched")
          return
        }

        if (isSsrUnverified) {
          if (
            gateStateRef.current === "allowed" &&
            verifiedPathnameRef.current === currentPathname
          ) {
            // 동일 하위 경로에서 이미 검증된 화면이 열려 있으면 작성 중 입력을 언마운트하지 않고 이전 검증 스냅샷을 유지한 채 서버 재조회만 요청한다.
            if (!hasTriggeredInitialServerRefreshRef.current) {
              hasTriggeredInitialServerRefreshRef.current = true
              router.refresh()
            }
            return
          }

          if (!hasTriggeredInitialServerRefreshRef.current) {
            hasTriggeredInitialServerRefreshRef.current = true
            setIsSessionExpired(false)
            updateGateState("checking")
            router.refresh()
            return
          }

          hasTriggeredInitialServerRefreshRef.current = false
          updateGateState("temporary-error")
          return
        }

        hasTriggeredInitialServerRefreshRef.current = false
        const didRefreshToken = getBrowserRefreshSequence() > refreshSeqBefore

        expectedOwnerIdRef.current = user.id
        setCommittedOwnerId(user.id)
        bindScreenOwner(user.id)
        hasSamePathSnapshotRef.current = true
        setCommittedRouteSnapshot({
          children: latestChildrenRef.current,
          pathname: currentPathname,
        })
        updateVerifiedPathname(currentPathname)
        setIsSessionExpired(false)
        updateGateState("allowed")

        if (didRefreshToken) {
          router.refresh()
        }
      } catch (error) {
        if (
          verifyRequestId.current !== requestId ||
          accountSwitchedLockedRef.current
        ) {
          return
        }

        if (error instanceof ApiError && error.status === 401) {
          if (
            gateStateRef.current === "allowed" &&
            verifiedPathnameRef.current === currentPathname &&
            (!isSsrUnverified || hasSamePathSnapshotRef.current)
          ) {
            // 이미 열려 있는 동일 하위 경로에서 재확인 401이 발생한 경우 입력 유실을 막기 위해 본문을 닫지 않고 상단 만료 배너를 표시한다.
            setIsSessionExpired(true)
            return
          }

          updateVerifiedPathname(null)
          setIsSessionExpired(false)
          updateGateState("checking")
          router.replace(getLoginRedirectHref())
          return
        }

        if (
          gateStateRef.current === "allowed" &&
          verifiedPathnameRef.current === currentPathname &&
          (!isSsrUnverified || hasSamePathSnapshotRef.current)
        ) {
          // 이미 검증된 동일 하위 경로에서 재확인 도중 일시적인 네트워크/5xx 장애가 발생해도 작성 중인 하위 폼을 언마운트하지 않는다.
          return
        }

        updateGateState("temporary-error")
      }
    }

    void verifyUser()

    return () => {
      if (verifyRequestId.current === requestId) {
        verifyRequestId.current += 1
      }
    }
  }, [
    bindScreenOwner,
    getLoginRedirectHref,
    initialSsrAuthState,
    isSsrUnverified,
    pathname,
    retryCount,
    router,
    ssrVerifiedUserId,
    updateGateState,
    updateVerifiedPathname,
  ])

  useEffect(() => {
    return subscribeAuthSession((event) => {
      verifyRequestId.current += 1
      const isCurrentRouteContentVisible =
        gateStateRef.current === "allowed" &&
        verifiedPathnameRef.current === pathnameRef.current &&
        (!isSsrUnverifiedRef.current || hasSamePathSnapshotRef.current)

      if (event.type === "authenticated") {
        if (accountSwitchedLockedRef.current) {
          return
        }

        if (
          typeof event.actorId === "number" &&
          expectedOwnerIdRef.current !== null &&
          event.actorId !== expectedOwnerIdRef.current
        ) {
          // 다른 계정으로 전환된 경우 소유자 기준 ID를 덮어쓰지 않고 계정 변경 안내 상태로 잠근다.
          accountSwitchedLockedRef.current = true
          setIsSessionExpired(false)
          updateGateState("account-switched")
          return
        }

        if (typeof event.actorId !== "number") {
          // 로그인 응답에 사용자 ID가 생략된 경우에는 기존 본문을 성급히 닫지 않고 /api/users/me 재조회로 동일 계정 여부를 판별한다.
          if (!isCurrentRouteContentVisible) {
            updateGateState("checking")
          }
          setRetryCount((count) => count + 1)
          return
        }

        setIsSessionExpired(false)

        if (isCurrentRouteContentVisible) {
          return
        }

        updateGateState("checking")
        setRetryCount((count) => count + 1)
        return
      }

      if (event.reason === "logged-out" || !isCurrentRouteContentVisible) {
        // 하위 경로 검증 도중이거나 미검증 상태면 숨겨진 배너만 켜두지 않고 즉시 로그인 화면으로 이동한다.
        updateVerifiedPathname(null)
        setIsSessionExpired(false)
        if (!accountSwitchedLockedRef.current) {
          updateGateState("checking")
        }
        router.replace(getLoginRedirectHref())
        return
      }

      // 현재 하위 경로 본문이 실제로 열려 있는 상태에서 세션만 만료된 경우 본문을 유지하고 상단 배너로 안내한다.
      setIsSessionExpired(true)
    })
  }, [getLoginRedirectHref, router, updateGateState, updateVerifiedPathname])

  /** 일시적인 서버·네트워크 오류 이후 로그인 상태 확인을 다시 시도한다. */
  const handleRetry = () => {
    updateGateState("checking")
    setRetryCount((count) => count + 1)
  }

  /** 다른 탭에서 계정이 전환된 경우 전체 페이지를 다시 불러와 새 계정의 SSR 데이터를 안전하게 수신한다. */
  const handleReloadForSwitchedAccount = () => {
    window.location.reload()
  }

  if (gateState === "account-switched" || hasRenderTimeSsrOwnerConflict) {
    return (
      <main className="flex flex-1 items-center justify-center bg-[#f5f8fb] px-6 py-16">
        <div
          role="alert"
          className="flex max-w-md flex-col items-center gap-4 rounded-xl border border-[#E3E9F0] bg-white px-6 py-8 text-center shadow-xs"
        >
          <p className="text-base font-bold text-gray-01">
            로그인 계정이 변경되었습니다
          </p>
          <p className="text-sm leading-6 text-gray-03">
            다른 창에서 새로운 계정으로 로그인되어 이전 계정의 마이페이지 화면을
            닫았습니다. 새 계정 정보를 불러오려면 화면을 새로고침해 주세요.
          </p>
          <Button
            type="button"
            variant="outline"
            size="md"
            onClick={handleReloadForSwitchedAccount}
            className="border-[#CBD6E2] bg-white font-semibold text-gray-01 hover:border-main-20 hover:text-main-10"
          >
            새 계정으로 불러오기
          </Button>
        </div>
      </main>
    )
  }

  if (gateState === "temporary-error") {
    return (
      <main className="flex flex-1 items-center justify-center bg-[#f5f8fb] px-6 py-16">
        <div
          role="alert"
          className="flex max-w-md flex-col items-center gap-4 rounded-xl border border-[#E3E9F0] bg-white px-6 py-8 text-center shadow-xs"
        >
          <p className="text-base font-bold text-gray-01">
            로그인 상태를 일시적으로 확인하지 못했습니다
          </p>
          <p className="text-sm leading-6 text-gray-03">
            네트워크 또는 서버 응답 지연으로 인증 정보를 불러오지 못했습니다.
            잠시 후 다시 시도해 주세요.
          </p>
          <Button
            type="button"
            variant="outline"
            size="md"
            onClick={handleRetry}
            className="border-[#CBD6E2] bg-white font-semibold text-gray-01 hover:border-main-20 hover:text-main-10"
          >
            다시 시도
          </Button>
        </div>
      </main>
    )
  }

  if (
    gateState !== "allowed" ||
    verifiedPathname !== pathname ||
    (isSsrUnverified && !canPreserveCommittedSamePathSnapshot)
  ) {
    return (
      <main className="flex flex-1 items-center justify-center bg-[#f5f8fb] px-6 py-16">
        <p className="text-sm text-gray-03">로그인 상태를 확인하고 있습니다.</p>
      </main>
    )
  }

  const renderedChildren =
    isSsrUnverified && canPreserveCommittedSamePathSnapshot
      ? committedRouteSnapshot.children
      : children

  return (
    <>
      {isSessionExpired ? (
        <section
          aria-label="세션 만료 안내"
          className="border-b border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950 md:px-8"
        >
          <div
            role="status"
            className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3"
          >
            <p className="font-medium">
              로그인 세션이 만료되었습니다. 입력 중인 내용을 확인한 뒤 다시
              로그인해 주세요.
            </p>
            <Button
              asChild
              size="sm"
              variant="outline"
              className="border-amber-400 bg-white font-semibold text-amber-950 hover:bg-amber-100"
            >
              <Link href={getLoginRedirectHref()}>다시 로그인하기</Link>
            </Button>
          </div>
        </section>
      ) : null}
      {renderedChildren}
    </>
  )
}
