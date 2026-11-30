import type { Meta, StoryObj } from "@storybook/nextjs-vite"
import { getRouter } from "@storybook/nextjs-vite/navigation.mock"
import { http, HttpResponse } from "msw"
import { expect, userEvent, waitFor, within } from "storybook/test"

import { authErrorCodes } from "@/shared/config"

import { MypageAuthGate } from "./mypage-auth-gate"

type GateStoryScenario =
  | "expired-then-refreshed"
  | "refresh-unauthorized"
  | "refresh-server-error-then-recovered"

const gateRequests: { method: string; pathname: string }[] = []

/** 스토리 간 마이페이지 가드 요청 기록을 초기화한다. */
function resetGateRequests() {
  gateRequests.length = 0
  return () => {
    gateRequests.length = 0
  }
}

/** 시나리오별 사용자 조회 및 토큰 재발급 MSW 핸들러를 생성한다. */
function createGateHandlers(scenario: GateStoryScenario) {
  let userAttempts = 0
  let refreshAttempts = 0

  return [
    http.get("/api/users/me", () => {
      userAttempts += 1
      gateRequests.push({ method: "GET", pathname: "/api/users/me" })

      if (scenario === "expired-then-refreshed" && userAttempts === 1) {
        return HttpResponse.json(
          {
            code: authErrorCodes.accessTokenExpired,
            message: "액세스 토큰이 만료되었습니다.",
            success: false,
          },
          { status: 401 }
        )
      }

      if (scenario === "refresh-unauthorized") {
        return HttpResponse.json(
          {
            code: authErrorCodes.accessTokenExpired,
            message: "액세스 토큰이 만료되었습니다.",
            success: false,
          },
          { status: 401 }
        )
      }

      if (
        scenario === "refresh-server-error-then-recovered" &&
        userAttempts === 1
      ) {
        return HttpResponse.json(
          {
            code: authErrorCodes.accessTokenExpired,
            message: "액세스 토큰이 만료되었습니다.",
            success: false,
          },
          { status: 401 }
        )
      }

      return HttpResponse.json({
        data: {
          email: "student@syu.ac.kr",
          id: 1,
          universityVerified: true,
        },
        success: true,
      })
    }),
    http.post("/api/auth/refresh", () => {
      refreshAttempts += 1
      gateRequests.push({ method: "POST", pathname: "/api/auth/refresh" })

      if (scenario === "refresh-unauthorized") {
        return HttpResponse.json(
          {
            code: authErrorCodes.authRequired,
            message: "로그인이 만료되었습니다.",
            success: false,
          },
          { status: 401 }
        )
      }

      if (
        scenario === "refresh-server-error-then-recovered" &&
        refreshAttempts === 1
      ) {
        return HttpResponse.json(
          {
            message: "일시적인 서버 오류입니다.",
            success: false,
          },
          { status: 503 }
        )
      }

      return HttpResponse.json({
        data: {
          email: "student@syu.ac.kr",
          id: 1,
          universityVerified: true,
        },
        success: true,
      })
    }),
  ]
}

const meta = {
  title: "Widgets/Mypage/MypageAuthGate",
  component: MypageAuthGate,
  args: {
    children: (
      <main className="p-8">
        <h1 className="text-xl font-bold text-gray-01">마이페이지 보호 영역</h1>
      </main>
    ),
  },
  parameters: {
    layout: "fullscreen",
    nextjs: {
      appDirectory: true,
      navigation: { pathname: "/mypage/settings" },
    },
    msw: { handlers: createGateHandlers("expired-then-refreshed") },
    docs: {
      story: { inline: false, height: "320px" },
      description: {
        component:
          "마이페이지 진입 시 브라우저 인증 상태를 확인하는 클라이언트 가드입니다. 만료된 Access Token은 자동 재발급 후 통과시키며, Refresh 401과 일시적 서버 5xx 장애를 구분합니다.",
      },
    },
  },
  beforeEach: resetGateRequests,
} satisfies Meta<typeof MypageAuthGate>

export default meta
type Story = StoryObj<typeof meta>

export const AllowedAfterTokenRefresh: Story = {
  /** 만료된 Access Token이 Refresh 후 재시도에 성공하면 리다이렉트 없이 본문을 표시한다. */
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(
      await canvas.findByRole("heading", { name: "마이페이지 보호 영역" })
    ).toBeVisible()
    expect(getRouter().replace).not.toHaveBeenCalled()
    expect(gateRequests).toEqual([
      { method: "GET", pathname: "/api/users/me" },
      { method: "POST", pathname: "/api/auth/refresh" },
      { method: "GET", pathname: "/api/users/me" },
    ])
  },
}

export const RedirectOnRefreshUnauthorized: Story = {
  parameters: {
    msw: { handlers: createGateHandlers("refresh-unauthorized") },
  },
  /** Refresh API가 401을 반환하면 현재 경로를 next로 보존해 로그인 페이지로 이동한다. */
  play: async () => {
    await waitFor(() => {
      expect(getRouter().replace).toHaveBeenCalledWith(
        "/login?next=%2Fmypage%2Fsettings"
      )
    })
    expect(gateRequests).toEqual([
      { method: "GET", pathname: "/api/users/me" },
      { method: "POST", pathname: "/api/auth/refresh" },
    ])
  },
}

export const TemporaryServerErrorRecovery: Story = {
  parameters: {
    msw: { handlers: createGateHandlers("refresh-server-error-then-recovered") },
  },
  /** Refresh 5xx 장애는 로그인 만료로 단정해 리다이렉트하지 않고 다시 시도로 복구한다. */
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "로그인 상태를 일시적으로 확인하지 못했습니다"
    )
    expect(getRouter().replace).not.toHaveBeenCalled()
    await userEvent.click(canvas.getByRole("button", { name: "다시 시도" }))
    await expect(
      await canvas.findByRole("heading", { name: "마이페이지 보호 영역" })
    ).toBeVisible()
    expect(getRouter().replace).not.toHaveBeenCalled()
  },
}
