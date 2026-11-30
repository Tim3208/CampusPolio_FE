"use client"

import { usePathname, useRouter } from "next/navigation"
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"

import { getCurrentUser } from "@/entities/user"
import { ApiError, subscribeAuthSession } from "@/shared/api"
import { appRoutes, getSafeNextPath, queryParams } from "@/shared/config"
import { Button } from "@/shared/ui/button"

type MypageAuthGateProps = {
  children: ReactNode
}

type GateState = "checking" | "allowed" | "temporary-error"

/**
 * 마이페이지 접근 전 브라우저 인증 상태를 확인하고 401과 일시 장애를 분리한다.
 * @param children 인증 성공 후 보여줄 마이페이지 화면
 * @returns 인증 확인 중 UI, 일시 오류 재시도 UI, 또는 마이페이지 화면
 */
export function MypageAuthGate({ children }: MypageAuthGateProps) {
  const pathname = usePathname()
  const router = useRouter()
  const verifyRequestId = useRef(0)
  const [gateState, setGateState] = useState<GateState>("checking")
  const [retryCount, setRetryCount] = useState(0)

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
      try {
        await getCurrentUser({ cache: "no-store" })

        if (verifyRequestId.current === requestId) {
          setGateState("allowed")
        }
      } catch (error) {
        if (verifyRequestId.current !== requestId) {
          return
        }

        if (error instanceof ApiError && error.status === 401) {
          router.replace(getLoginRedirectHref())
          return
        }

        setGateState("temporary-error")
      }
    }

    void verifyUser()

    return () => {
      if (verifyRequestId.current === requestId) {
        verifyRequestId.current += 1
      }
    }
  }, [getLoginRedirectHref, retryCount, router])

  useEffect(() => {
    return subscribeAuthSession((event) => {
      verifyRequestId.current += 1

      if (event.type === "cleared") {
        setGateState("checking")
        router.replace(getLoginRedirectHref())
      }
    })
  }, [getLoginRedirectHref, router])

  /** 일시적인 서버·네트워크 오류 이후 로그인 상태 확인을 다시 시도한다. */
  const handleRetry = () => {
    setGateState("checking")
    setRetryCount((count) => count + 1)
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

  return children
}
