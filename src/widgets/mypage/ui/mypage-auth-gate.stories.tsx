import type { Meta, StoryObj } from "@storybook/nextjs-vite"
import { getRouter } from "@storybook/nextjs-vite/navigation.mock"
import { http, HttpResponse } from "msw"
import { expect, userEvent, waitFor, within } from "storybook/test"

import { apiRequest, notifyAuthSessionAuthenticated } from "@/shared/api"
import { authApiPaths, authErrorCodes } from "@/shared/config"

import { MypageAuthGate } from "./mypage-auth-gate"

type GateStoryScenario =
  | "expired-then-refreshed"
  | "refresh-unauthorized"
  | "refresh-server-error-then-recovered"
  | "in-page-session-expired"
  | "explicit-logout"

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

/** 시나리오별 사용자 조회·토큰 재발급·로그아웃 MSW 핸들러를 생성한다. */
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
    http.post("/api/auth/logout", () => {
      gateRequests.push({ method: "POST", pathname: "/api/auth/logout" })
      return HttpResponse.json({
        message: "로그아웃 완료",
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
          "마이페이지 진입 시 브라우저 인증 상태를 확인하는 클라이언트 가드입니다. 만료된 Access Token은 자동 재발급 후 통과시키며, 진입 후 세션 만료 시에는 작성 중인 폼 입력을 보존한 채 상단 배너로 재로그인을 안내합니다.",
      },
    },
  },
  beforeEach: resetGateRequests,
} satisfies Meta<typeof MypageAuthGate>

export default meta
type Story = StoryObj<typeof meta>

export const AllowedAfterTokenRefresh: Story = {
  /** 만료된 Access Token이 Refresh 후 재시도에 성공하면 리다이렉트 없이 본문을 표시하고 서버 데이터를 1회 갱신한다. */
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(
      await canvas.findByRole("heading", { name: "마이페이지 보호 영역" })
    ).toBeVisible()
    expect(getRouter().replace).not.toHaveBeenCalled()
    expect(getRouter().refresh).toHaveBeenCalledTimes(1)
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
  /** 초기 진입에서 Refresh API가 401을 반환하면 현재 경로를 next로 보존해 로그인 페이지로 이동한다. */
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

export const InPageSessionExpiredPreservesDraftAndShowsBanner: Story = {
  parameters: {
    msw: { handlers: createGateHandlers("in-page-session-expired") },
  },
  render: () => (
    <MypageAuthGate>
      <main className="space-y-4 p-8">
        <h1 className="text-xl font-bold text-gray-01">마이페이지 보호 영역</h1>
        <label className="block text-sm font-semibold text-gray-01">
          임시 닉네임 입력
          <input
            defaultValue="보존해야 하는 입력값"
            className="mt-1 block rounded border border-slate-300 px-3 py-2 text-sm text-gray-01"
          />
        </label>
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
  /** 이미 진입한 뒤 화면 내 저장에서 Refresh 401이 발생하면 수정한 DOM 입력을 언마운트하지 않고 상단 재로그인 배너를 표시한다. */
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(
      await canvas.findByRole("heading", { name: "마이페이지 보호 영역" })
    ).toBeVisible()
    const nicknameInput = canvas.getByLabelText("임시 닉네임 입력")
    await userEvent.clear(nicknameInput)
    await userEvent.type(nicknameInput, "수정중인 새 닉네임")
    await userEvent.click(
      canvas.getByRole("button", { name: "내부 만료 요청 실행" })
    )
    await expect(
      await canvas.findByRole("link", { name: "다시 로그인하기" })
    ).toHaveAttribute("href", "/login?next=%2Fmypage%2Fsettings")
    expect(canvas.getByLabelText("임시 닉네임 입력")).toHaveValue(
      "수정중인 새 닉네임"
    )
    expect(getRouter().replace).not.toHaveBeenCalled()
  },
}

export const CrossTabAccountSwitchShowsReloadNotice: Story = {
  parameters: {
    msw: { handlers: createGateHandlers("explicit-logout") },
  },
  render: () => (
    <MypageAuthGate>
      <main className="p-8">
        <h1 className="text-xl font-bold text-gray-01">마이페이지 보호 영역</h1>
        <button
          type="button"
          onClick={() => {
            notifyAuthSessionAuthenticated({ actorId: 2, broadcast: false })
          }}
        >
          다른 탭 계정 전환 전파
        </button>
      </main>
    </MypageAuthGate>
  ),
  /** 다른 탭에서 새로운 계정으로 로그인한 이벤트가 수신되면 이전 계정 본문을 닫고 새로고침 안내를 표시한다. */
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(
      await canvas.findByRole("heading", { name: "마이페이지 보호 영역" })
    ).toBeVisible()
    await userEvent.click(
      canvas.getByRole("button", { name: "다른 탭 계정 전환 전파" })
    )
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "로그인 계정이 변경되었습니다"
    )
    expect(
      canvas.queryByRole("heading", { name: "마이페이지 보호 영역" })
    ).not.toBeInTheDocument()
  },
}

export const CrossTabLoginDuringInitialCheckHidesStaleContent: Story = {
  parameters: {
    msw: {
      handlers: [
        http.get("/api/users/me", async () => {
          gateRequests.push({ method: "GET", pathname: "/api/users/me" })
          await new Promise((resolve) => setTimeout(resolve, 120))
          return HttpResponse.json({
            data: {
              email: "userB@syu.ac.kr",
              id: 2,
              universityVerified: true,
            },
            success: true,
          })
        }),
      ],
    },
  },
  /** 첫 인증 확인이 끝나기 전에 다른 탭 로그인 이벤트가 도착하면 이전 계정 SSR 본문을 열지 않고 계정 변경 안내를 표시한다. */
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    notifyAuthSessionAuthenticated({ actorId: 2, broadcast: false })
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "로그인 계정이 변경되었습니다"
    )
    expect(
      canvas.queryByRole("heading", { name: "마이페이지 보호 영역" })
    ).not.toBeInTheDocument()
  },
}

export const ExplicitLogoutRedirectsImmediately: Story = {
  parameters: {
    msw: { handlers: createGateHandlers("explicit-logout") },
  },
  render: () => (
    <MypageAuthGate>
      <main className="p-8">
        <h1 className="text-xl font-bold text-gray-01">마이페이지 보호 영역</h1>
        <button
          type="button"
          onClick={() => {
            void apiRequest(authApiPaths.logout, { method: "POST" })
          }}
        >
          로그아웃 실행
        </button>
      </main>
    </MypageAuthGate>
  ),
  /** 명시적 로그아웃이 실행되면 보호 본문을 닫고 즉시 로그인 페이지로 이동한다. */
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(
      await canvas.findByRole("heading", { name: "마이페이지 보호 영역" })
    ).toBeVisible()
    await userEvent.click(canvas.getByRole("button", { name: "로그아웃 실행" }))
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
