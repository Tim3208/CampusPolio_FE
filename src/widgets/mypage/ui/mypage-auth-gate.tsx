"use client"

import Link from "next/link"
import { usePathname, useRouter } from "next/navigation"
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"

import { getCurrentUser } from "@/entities/user"
import {
  ApiError,
  getBrowserRefreshSequence,
  seedBrowserAuthActor,
  subscribeAuthSession,
} from "@/shared/api"
import { appRoutes, getSafeNextPath, queryParams } from "@/shared/config"
import { Button } from "@/shared/ui/button"

type MypageAuthGateProps = {
  children: ReactNode
  initialUserId?: number | null
}

type GateState =
  | "checking"
  | "allowed"
  | "temporary-error"
  | "account-switched"

/**
 * 마이페이지 접근 전 브라우저 인증 상태를 확인하고 401과 일시 장애를 분리한다.
 * SSR에서 렌더링된 사용자(`initialUserId`)와 브라우저 현재 쿠키 사용자가 다르면 이전 계정 본문을 노출하지 않고 즉시 계정 변경 안내로 전환하며,
 * 한 번 계정 변경이 감지된 뒤에는 경로 이동으로도 이전 SSR 트리가 다시 열리지 않도록 고정한다.
 * @param props 인증 성공 후 보여줄 마이페이지 화면 및 SSR 초기 사용자 ID
 * @returns 인증 확인 중 UI, 일시 오류/계정 변경 안내 UI, 또는 마이페이지 화면
 */
export function MypageAuthGate({
  children,
  initialUserId,
}: MypageAuthGateProps) {
  const pathname = usePathname()
  const router = useRouter()
  const verifyRequestId = useRef(0)
  const gateStateRef = useRef<GateState>("checking")
  const expectedOwnerIdRef = useRef<number | null>(
    typeof initialUserId === "number" ? initialUserId : null
  )
  const accountSwitchedLockedRef = useRef(false)
  const hasTriggeredInitialServerRefreshRef = useRef(false)
  const [gateState, setGateState] = useState<GateState>("checking")
  const [isSessionExpired, setIsSessionExpired] = useState(false)
  const [retryCount, setRetryCount] = useState(0)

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
    if (typeof initialUserId === "number") {
      seedBrowserAuthActor(initialUserId)
      if (
        !accountSwitchedLockedRef.current &&
        expectedOwnerIdRef.current === null
      ) {
        expectedOwnerIdRef.current = initialUserId
      }
    }

    const requestId = verifyRequestId.current + 1
    verifyRequestId.current = requestId

    /**
     * 현재 로그인 상태를 확인하고 401 인증 만료·비로그인일 때만 로그인 화면으로 이동한다.
     * SSR 본문 소유자와 다른 계정이 감지되면 본문을 열지 않고 계정 변경 안내로 잠근다.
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

        const didRefreshToken = getBrowserRefreshSequence() > refreshSeqBefore
        const shouldRefreshUnauthenticatedSsr =
          initialUserId === null && !hasTriggeredInitialServerRefreshRef.current

        expectedOwnerIdRef.current = user.id
        setIsSessionExpired(false)
        updateGateState("allowed")

        if (didRefreshToken || shouldRefreshUnauthenticatedSsr) {
          hasTriggeredInitialServerRefreshRef.current = true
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
          expectedOwnerIdRef.current = null
          setIsSessionExpired(false)
          updateGateState("checking")
          router.replace(getLoginRedirectHref())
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
  }, [getLoginRedirectHref, initialUserId, retryCount, router, updateGateState])

  useEffect(() => {
    return subscribeAuthSession((event) => {
      verifyRequestId.current += 1

      if (event.type === "authenticated") {
        if (accountSwitchedLockedRef.current) {
          return
        }

        if (
          expectedOwnerIdRef.current !== null &&
          event.actorId !== expectedOwnerIdRef.current
        ) {
          // 다른 계정으로 전환된 경우 소유자 기준 ID를 덮어쓰지 않고 계정 변경 안내 상태로 잠근다.
          accountSwitchedLockedRef.current = true
          setIsSessionExpired(false)
          updateGateState("account-switched")
          return
        }

        setIsSessionExpired(false)

        if (gateStateRef.current === "allowed") {
          return
        }

        updateGateState("checking")
        setRetryCount((count) => count + 1)
        return
      }

      if (
        event.reason === "logged-out" ||
        gateStateRef.current !== "allowed"
      ) {
        accountSwitchedLockedRef.current = false
        expectedOwnerIdRef.current = null
        setIsSessionExpired(false)
        updateGateState("checking")
        router.replace(getLoginRedirectHref())
        return
      }

      // 이미 마이페이지 본문이 열린 상태에서 세션만 만료된 경우 소유자 기준 ID는 유지한 채 배너로 안내한다.
      setIsSessionExpired(true)
    })
  }, [getLoginRedirectHref, router, updateGateState])

  /** 일시적인 서버·네트워크 오류 이후 로그인 상태 확인을 다시 시도한다. */
  const handleRetry = () => {
    updateGateState("checking")
    setRetryCount((count) => count + 1)
  }

  /** 다른 탭에서 계정이 전환된 경우 전체 페이지를 다시 불러와 새 계정의 SSR 데이터를 안전하게 수신한다. */
  const handleReloadForSwitchedAccount = () => {
    window.location.reload()
  }

  if (gateState === "account-switched") {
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

  if (gateState !== "allowed") {
    return (
      <main className="flex flex-1 items-center justify-center bg-[#f5f8fb] px-6 py-16">
        <p className="text-sm text-gray-03">로그인 상태를 확인하고 있습니다.</p>
      </main>
    )
  }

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
      {children}
    </>
  )
}
