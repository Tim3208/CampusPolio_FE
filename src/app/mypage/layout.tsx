import { headers } from "next/headers"
import type { Metadata } from "next"
import type { ReactNode } from "react"

import { getCurrentUser } from "@/entities/user"
import {
  extractAccessTokenCookiePair,
  getServerAccessTokenHeaders,
} from "@/shared/api"
import { mockConfig } from "@/shared/config"
import {
  MypageAuthGate,
  MypageShell,
  type MypageInitialSsrAuthState,
} from "@/widgets/mypage"

export const metadata: Metadata = {
  title: "마이페이지 | CampusPolio",
  description: "CampusPolio 마이페이지",
}

type LayoutProps = {
  children: ReactNode
}

/**
 * 마이페이지 SSR 렌더링 시점의 인증 소유자 상태를 판별해 클라이언트 가드에 전달한다.
 * 쿠키가 아예 없으면 `unauthenticated`, 쿠키가 있으나 만료·일시 오류로 소유자 확정 전이면 `unverified`로 분리해
 * 서버 소유자가 확정되기 전에는 기존 SSR `children`이 열리지 않도록 보호한다.
 * @returns SSR 초기 인증 상태
 */
async function resolveInitialMypageSsrAuthState(): Promise<MypageInitialSsrAuthState> {
  const requestHeaders = await headers()
  const rawCookie = requestHeaders.get("cookie")

  if (!rawCookie) {
    return { status: "unauthenticated" }
  }

  if (!extractAccessTokenCookiePair(rawCookie)) {
    return { status: "unverified" }
  }

  const authHeaders = getServerAccessTokenHeaders(rawCookie)
  if (!mockConfig.useMockApi && !authHeaders) {
    return { status: "unverified" }
  }

  try {
    const user = await getCurrentUser({
      cache: "no-store",
      ...(authHeaders ? { headers: authHeaders } : {}),
    })
    return { status: "authenticated", userId: user.id }
  } catch {
    return { status: "unverified" }
  }
}

/**
 * 마이페이지 하위 라우트에 클라이언트 로그인 가드와 공통 shell을 적용한다.
 * @param children 현재 탭 본문
 * @returns 마이페이지 레이아웃 UI
 */
export default async function Layout({ children }: LayoutProps) {
  const initialSsrAuthState = await resolveInitialMypageSsrAuthState()

  return (
    <MypageAuthGate initialSsrAuthState={initialSsrAuthState}>
      <MypageShell>{children}</MypageShell>
    </MypageAuthGate>
  )
}
