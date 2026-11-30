import { headers } from "next/headers"
import type { Metadata } from "next"
import type { ReactNode } from "react"

import { getCurrentUser } from "@/entities/user"
import {
  extractAccessTokenCookiePair,
  getServerAccessTokenHeaders,
} from "@/shared/api"
import { mockConfig } from "@/shared/config"
import { MypageAuthGate, MypageShell } from "@/widgets/mypage"

export const metadata: Metadata = {
  title: "마이페이지 | CampusPolio",
  description: "CampusPolio 마이페이지",
}

type LayoutProps = {
  children: ReactNode
}

/**
 * 마이페이지 SSR 렌더링 시점의 쿠키 사용자 ID를 조회해 클라이언트 가드에 전달한다.
 * 비로그인·만료·일시 오류 시에는 `null`을 반환해 브라우저 가드가 후속 분기하도록 한다.
 * @returns SSR 시점에 확인된 양수 사용자 ID 또는 `null`
 */
async function resolveInitialMypageUserId(): Promise<number | null> {
  const requestHeaders = await headers()
  const rawCookie = requestHeaders.get("cookie")

  if (!extractAccessTokenCookiePair(rawCookie)) {
    return null
  }

  const authHeaders = getServerAccessTokenHeaders(rawCookie)
  if (!mockConfig.useMockApi && !authHeaders) {
    return null
  }

  try {
    const user = await getCurrentUser({
      cache: "no-store",
      ...(authHeaders ? { headers: authHeaders } : {}),
    })
    return user.id
  } catch {
    return null
  }
}

/**
 * 마이페이지 하위 라우트에 클라이언트 로그인 가드와 공통 shell을 적용한다.
 * @param children 현재 탭 본문
 * @returns 마이페이지 레이아웃 UI
 */
export default async function Layout({ children }: LayoutProps) {
  const initialUserId = await resolveInitialMypageUserId()

  return (
    <MypageAuthGate initialUserId={initialUserId}>
      <MypageShell>{children}</MypageShell>
    </MypageAuthGate>
  )
}
