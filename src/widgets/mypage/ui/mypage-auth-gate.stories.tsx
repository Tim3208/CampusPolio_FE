import type { Meta, StoryObj } from "@storybook/nextjs-vite"
import { getRouter } from "@storybook/nextjs-vite/navigation.mock"
import { http, HttpResponse } from "msw"
import { expect, userEvent, waitFor, within } from "storybook/test"

import { apiRequest } from "@/shared/api"
import { authErrorCodes } from "@/shared/config"

import { MypageAuthGate } from "./mypage-auth-gate"

type GateStoryScenario =
  | "expired-then-refreshed"
  | "refresh-unauthorized"
  | "refresh-server-error-then-recovered"
  | "in-page-session-expired"

const gateRequests: { method: string; pathname: string }[] = []
const gateState = {
  refreshAttempts: 0,
  refreshed: false,
  userAttempts: 0,
}

/** 스토리 재실행 시 요청 기록과 시나리오 카운터를 모두 초기화한다. */
function resetGateRequests() {
  gateRequests.length = 0
  gateState.userAttempts = 0
  gateState.refreshAttempts = 0
  gateState.refreshed = false

  return () => {
    gateRequests.length = 0
    gateState.userAttempts = 0
    gateState.refreshAttempts = 0
    gateState.refreshed = false
  }
}

/** 시나리오별 사용자 조회 및 토큰 재발급 MSW 핸들러를 생성한다. */
function createGateHandlers(scenario: GateStoryScenario) {
  return [
    http.get("/api/users/me", () => {
      gateState.userAttempts += 1
      gateRequests.push({ method: "GET", pathname: "/api/users/me" })

      if (
        (scenario === "expired-then-refreshed" ||
          scenario === "refresh-server-error-then-recovered") &&
        !gateState.refreshed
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
      gateState.refreshAttempts += 1
      gateRequests.push({ method: "POST", pathname: "/api/auth/refresh" })

      if (
        scenario === "refresh-unauthorized" ||
        scenario === "in-page-session-expired"
      ) {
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
        gateState.refreshAttempts === 1
      ) {
        return HttpResponse.json(
          {
            message: "일시적인 서버 오류입니다.",
            success: false,
          },
          { status: 503 }
        )
      }

      gateState.refreshed = true
      return HttpResponse.json({
        data: {
          email: "student@syu.ac.kr",
          id: 1,
          universityVerified: true,
        },
        success: true,
      })
    }),
    http.patch("/api/profile", () => {
      gateRequests.push({ method: "PATCH", pathname: "/api/profile" })

      return HttpResponse.json(
        {
          code: authErrorCodes.accessTokenExpired,
          message: "액세스 토큰이 만료되었습니다.",
          success: false,
        },
        { status: 401 }
      )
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
  /** Refresh 5xx 장애는 로그인 만료로 단정해 리다이렉트하지 않고 다시 시도 시 두 번째 Refresh 성공 후 복구한다. */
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
    expect(gateRequests).toEqual([
      { method: "GET", pathname: "/api/users/me" },
      { method: "POST", pathname: "/api/auth/refresh" },
      { method: "GET", pathname: "/api/users/me" },
      { method: "POST", pathname: "/api/auth/refresh" },
      { method: "GET", pathname: "/api/users/me" },
    ])
  },
}

export const RedirectOnInPageSessionExpired: Story = {
  parameters: {
    msw: { handlers: createGateHandlers("in-page-session-expired") },
  },
  render: () => (
    <MypageAuthGate>
      <main className="p-8">
        <h1 className="text-xl font-bold text-gray-01">마이페이지 보호 영역</h1>
        <button
          type="button"
          onClick={() => {
            void apiRequest("/api/profile", {
              body: { nickname: "만료확인" },
              method: "PATCH",
            }).catch(() => {})
          }}
        >
          내부 만료 요청 실행
        </button>
      </main>
    </MypageAuthGate>
  ),
  /** 이미 진입한 뒤 화면 내부 요청에서 Refresh 401이 발생하면 보호 본문을 닫고 로그인으로 이동한다. */
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(
      await canvas.findByRole("heading", { name: "마이페이지 보호 영역" })
    ).toBeVisible()
    await userEvent.click(
      canvas.getByRole("button", { name: "내부 만료 요청 실행" })
    )
    await waitFor(() => {
      expect(getRouter().replace).toHaveBeenCalledWith(
        "/login?next=%2Fmypage%2Fsettings"
      )
    })
    expect(
      canvas.queryByRole("heading", { name: "마이페이지 보호 영역" })
    ).not.toBeInTheDocument()
  },
}
