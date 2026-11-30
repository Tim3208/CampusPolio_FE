"use client"

import Link from "next/link"
import { usePathname, useRouter } from "next/navigation"
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"

import { getCurrentUser } from "@/entities/user"
import {
  ApiError,
  getBrowserRefreshSequence,
  subscribeAuthSession,
} from "@/shared/api"
import { appRoutes, getSafeNextPath, queryParams } from "@/shared/config"
import { Button } from "@/shared/ui/button"

type MypageAuthGateProps = {
  children: ReactNode
}

type GateState = "checking" | "allowed" | "temporary-error" | "account-switched"

/**
 * 마이페이지 접근 전 브라우저 인증 상태를 확인하고 401과 일시 장애를 분리한다.
 * 초기 조회 중 토큰 재발급으로 복구된 경우 `router.refresh()`로 서버 데이터를 갱신하며,
 * 이미 진입한 뒤 세션 만료 시에는 입력 유실 방지를 위해 상단 배너를, 다른 탭 계정 전환 시에는 전환 안내를 표시한다.
 * @param children 인증 성공 후 보여줄 마이페이지 화면
 * @returns 인증 확인 중 UI, 일시 오류/계정 전환 안내 UI, 또는 마이페이지 화면
 */
export function MypageAuthGate({ children }: MypageAuthGateProps) {
  const pathname = usePathname()
  const router = useRouter()
  const verifyRequestId = useRef(0)
  const gateStateRef = useRef<GateState>("checking")
  const verifiedUserIdRef = useRef<number | null>(null)
  const accountSwitchedRef = useRef(false)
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
    const requestId = verifyRequestId.current + 1
    verifyRequestId.current = requestId

    /**
     * 현재 로그인 상태를 확인하고 401 인증 만료·비로그인일 때만 로그인 화면으로 이동한다.
     * 네트워크 오류나 서버 5xx는 로그인 만료로 단정하지 않고 재시도 화면을 표시한다.
     */
    async function verifyUser() {
      if (accountSwitchedRef.current) {
        return
      }

      const refreshSeqBefore = getBrowserRefreshSequence()

      try {
        const user = await getCurrentUser({ cache: "no-store" })

        if (verifyRequestId.current !== requestId || accountSwitchedRef.current) {
          return
        }

        if (
          verifiedUserIdRef.current !== null &&
          verifiedUserIdRef.current !== user.id
        ) {
          accountSwitchedRef.current = true
          setIsSessionExpired(false)
          updateGateState("account-switched")
          return
        }

        const didRefreshToken = getBrowserRefreshSequence() > refreshSeqBefore
        verifiedUserIdRef.current = user.id
        setIsSessionExpired(false)
        updateGateState("allowed")

        if (didRefreshToken) {
          router.refresh()
        }
      } catch (error) {
        if (verifyRequestId.current !== requestId || accountSwitchedRef.current) {
          return
        }

        if (error instanceof ApiError && error.status === 401) {
          setIsSessionExpired(false)
          updateGateState("checking")
          router.replace(getLoginRedirectHref())
          return
        }

        if (gateStateRef.current === "allowed") {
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
  }, [getLoginRedirectHref, retryCount, router, updateGateState])

  useEffect(() => {
    return subscribeAuthSession((event) => {
      verifyRequestId.current += 1

      if (event.type === "authenticated") {
        if (accountSwitchedRef.current) {
          return
        }

        if (
          verifiedUserIdRef.current !== null &&
          typeof event.actorId === "number" &&
          event.actorId !== verifiedUserIdRef.current
        ) {
          accountSwitchedRef.current = true
          setIsSessionExpired(false)
          updateGateState("account-switched")
          return
        }

        setIsSessionExpired(false)

        if (
          gateStateRef.current !== "allowed" ||
          typeof event.actorId !== "number"
        ) {
          if (gateStateRef.current !== "allowed") {
            updateGateState("checking")
          }
          setRetryCount((count) => count + 1)
        }
        return
      }

      if (
        event.reason === "logged-out" ||
        gateStateRef.current !== "allowed"
      ) {
        setIsSessionExpired(false)
        if (!accountSwitchedRef.current) {
          updateGateState("checking")
        }
        router.replace(getLoginRedirectHref())
        return
      }

      // 이미 마이페이지 본문이 열린 상태(프로필 수정 등)에서 세션이 만료되면 입력 유실을 막기 위해 본문을 유지하고 배너로 안내한다.
      setIsSessionExpired(true)
    })
  }, [getLoginRedirectHref, router, updateGateState])

  /** 일시적인 서버·네트워크 오류 이후 로그인 상태 확인을 다시 시도한다. */
  const handleRetry = () => {
    updateGateState("checking")
    setRetryCount((count) => count + 1)
  }

  /** 다른 탭에서 계정이 전환된 경우 전체 페이지를 다시 불러와 새 계정의 SSR 데이터를 수신한다. */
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
