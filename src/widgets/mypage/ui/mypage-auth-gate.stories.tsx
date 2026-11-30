import { useState } from "react"
import type { Meta, StoryObj } from "@storybook/nextjs-vite"
import { getRouter, usePathname } from "@storybook/nextjs-vite/navigation.mock"
import { http, HttpResponse } from "msw"
import { expect, userEvent, waitFor, within } from "storybook/test"

import { apiRequest, notifyAuthSessionAuthenticated } from "@/shared/api"
import { authApiPaths, authErrorCodes } from "@/shared/config"

import {
  MypageAuthGate,
  type MypageInitialSsrAuthState,
} from "./mypage-auth-gate"

type GateStoryScenario =
  | "expired-then-refreshed"
  | "refresh-unauthorized"
  | "refresh-server-error-then-recovered"
  | "in-page-session-expired"
  | "explicit-logout"
  | "cross-tab-account-switch"

const gateRequests: { method: string; pathname: string }[] = []
const gateState = {
  activeUserId: 1,
  failUserMe503: false,
  refreshAttempts: 0,
  refreshed: false,
  userAttempts: 0,
}

/** 스토리 재실행 시 요청 기록과 시나리오 카운터를 모두 초기화한다. */
function resetGateRequests() {
  gateRequests.length = 0
  gateState.activeUserId = 1
  gateState.failUserMe503 = false
  gateState.userAttempts = 0
  gateState.refreshAttempts = 0
  gateState.refreshed = false

  return () => {
    gateRequests.length = 0
    gateState.activeUserId = 1
    gateState.failUserMe503 = false
    gateState.userAttempts = 0
    gateState.refreshAttempts = 0
    gateState.refreshed = false
    usePathname.mockRestore()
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

      if (gateState.failUserMe503) {
        return HttpResponse.json(
          { message: "일시적 서버 오류", success: false },
          { status: 503 }
        )
      }

      return HttpResponse.json({
        data: {
          email: `student${gateState.activeUserId}@syu.ac.kr`,
          id: gateState.activeUserId,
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
          email: `student${gateState.activeUserId}@syu.ac.kr`,
          id: gateState.activeUserId,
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
          "마이페이지 진입 시 브라우저 인증 상태를 확인하는 클라이언트 가드입니다. 만료된 Access Token이 갱신되면 SSR 데이터를 새로고침하고, 진입 후 세션 만료 시 입력값을 보존하며, 타 계정 전환 시 이전 폼 상태를 즉시 초기화합니다.",
      },
    },
  },
  beforeEach: resetGateRequests,
} satisfies Meta<typeof MypageAuthGate>

export default meta
type Story = StoryObj<typeof meta>

export const AllowedAfterTokenRefresh: Story = {
  /** 만료된 Access Token이 Refresh 후 재시도에 성공하면 router.refresh()로 SSR 데이터를 갱신하며 본문을 표시한다. */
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
    expect(getRouter().refresh).toHaveBeenCalledTimes(1)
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
  /** 이미 진입한 뒤 화면 내 저장에서 Refresh 401이 발생하면 입력 중인 폼을 언마운트하지 않고 상단 재로그인 배너를 표시한다. */
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(
      await canvas.findByRole("heading", { name: "마이페이지 보호 영역" })
    ).toBeVisible()
    const nicknameInput = canvas.getByLabelText("임시 닉네임 입력")
    await userEvent.clear(nicknameInput)
    await userEvent.type(nicknameInput, "직접 수정한 닉네임 초안")
    await userEvent.click(
      canvas.getByRole("button", { name: "내부 만료 요청 실행" })
    )
    await expect(
      await canvas.findByRole("link", { name: "다시 로그인하기" })
    ).toHaveAttribute("href", "/login?next=%2Fmypage%2Fsettings")
    expect(canvas.getByLabelText("임시 닉네임 입력")).toHaveValue(
      "직접 수정한 닉네임 초안"
    )
    expect(getRouter().replace).not.toHaveBeenCalled()
  },
}

export const InitialSsrUserMismatchBlocksStaleChildren: Story = {
  args: {
    initialSsrAuthState: { status: "authenticated", userId: 2 },
  },
  parameters: {
    msw: { handlers: createGateHandlers("cross-tab-account-switch") },
  },
  /** SSR이 계정 B(2)로 렌더링된 직후 브라우저 쿠키가 계정 A(1)로 확인되면 이전 SSR 본문을 마운트하지 않고 계정 변경 안내를 표시한다. */
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "로그인 계정이 변경되었습니다"
    )
    expect(
      canvas.queryByRole("heading", { name: "마이페이지 보호 영역" })
    ).not.toBeInTheDocument()
  },
}

export const UnverifiedSsrHoldsChildrenUntilServerRefresh: Story = {
  args: {
    initialSsrAuthState: { status: "unverified" },
  },
  parameters: {
    msw: { handlers: createGateHandlers("cross-tab-account-switch") },
  },
  /** SSR 소유자 조회가 실패한 상태(unverified)에서는 브라우저 인증이 성공하더라도 router.refresh()가 새 SSR 본문을 내려주기 전까지 기존 본문을 노출하지 않는다. */
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await waitFor(() => {
      expect(getRouter().refresh).toHaveBeenCalledTimes(1)
    })
    expect(
      canvas.getByText("로그인 상태를 확인하고 있습니다.")
    ).toBeVisible()
    expect(
      canvas.queryByRole("heading", { name: "마이페이지 보호 영역" })
    ).not.toBeInTheDocument()
  },
}

export const SilentCookieSwitchBlocksFirstProfileSave: Story = {
  parameters: {
    msw: { handlers: createGateHandlers("cross-tab-account-switch") },
  },
  render: () => (
    <MypageAuthGate initialSsrAuthState={{ status: "authenticated", userId: 1 }}>
      <main className="space-y-4 p-8">
        <h1 className="text-xl font-bold text-gray-01">마이페이지 보호 영역</h1>
        <button
          type="button"
          onClick={() => {
            // BroadcastChannel 알림이 도착하기 전에 쿠키만 계정 B(2)로 바뀐 상태를 재현한다.
            gateState.activeUserId = 2
            void apiRequest("/api/profile", {
              body: { nickname: "계정A입력값" },
              method: "PATCH",
            }).catch(() => {})
          }}
        >
          신호 지연 상태에서 프로필 저장
        </button>
      </main>
    </MypageAuthGate>
  ),
  /** 계정 전환 알림보다 먼저 프로필 첫 저장이 호출되더라도 PATCH /api/profile 전송 전에 차단하고 계정 변경 안내로 전환한다. */
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(
      await canvas.findByRole("heading", { name: "마이페이지 보호 영역" })
    ).toBeVisible()
    await userEvent.click(
      canvas.getByRole("button", { name: "신호 지연 상태에서 프로필 저장" })
    )
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "로그인 계정이 변경되었습니다"
    )
    expect(
      gateRequests.some((entry) => entry.pathname === "/api/profile")
    ).toBe(false)
  },
}

export const CrossTabAccountSwitchResetsStaleForm: Story = {
  parameters: {
    msw: { handlers: createGateHandlers("cross-tab-account-switch") },
  },
  render: () => (
    <MypageAuthGate>
      <main className="space-y-4 p-8">
        <h1 className="text-xl font-bold text-gray-01">마이페이지 보호 영역</h1>
        <label className="block text-sm font-semibold text-gray-01">
          계정별 닉네임 입력
          <input
            defaultValue="초기값"
            className="mt-1 block rounded border border-slate-300 px-3 py-2 text-sm text-gray-01"
          />
        </label>
        <button
          type="button"
          onClick={() => {
            gateState.activeUserId = 2
            notifyAuthSessionAuthenticated({ actorId: 2, broadcast: false })
          }}
        >
          다른 계정 로그인 반영
        </button>
      </main>
    </MypageAuthGate>
  ),
  /** 다른 탭에서 계정이 A(1)에서 B(2)로 전환되면 이전 계정의 SSR 마이페이지 본문을 즉시 닫고 계정 변경 안내를 표시한다. */
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(
      await canvas.findByRole("heading", { name: "마이페이지 보호 영역" })
    ).toBeVisible()
    const inputBeforeSwitch = canvas.getByLabelText("계정별 닉네임 입력")
    await userEvent.clear(inputBeforeSwitch)
    await userEvent.type(inputBeforeSwitch, "계정A수정중")
    expect(inputBeforeSwitch).toHaveValue("계정A수정중")

    await userEvent.click(
      canvas.getByRole("button", { name: "다른 계정 로그인 반영" })
    )
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "로그인 계정이 변경되었습니다"
    )
    expect(
      canvas.queryByLabelText("계정별 닉네임 입력")
    ).not.toBeInTheDocument()
  },
}

/** 이미 allowed 상태인 가드에 새 SSR 인증 props가 전달되거나 재확인 중 503이 발생할 때의 렌더 가드 하네스 */
function DynamicSsrPropsHarness() {
  const [ssrState, setSsrState] = useState<MypageInitialSsrAuthState>({
    status: "authenticated",
    userId: 1,
  })
  const [ssrOwnerLabel, setSsrOwnerLabel] = useState("계정A본문")

  return (
    <MypageAuthGate initialSsrAuthState={ssrState}>
      <main className="space-y-4 p-8">
        <h1 className="text-xl font-bold text-gray-01">{ssrOwnerLabel}</h1>
        <label className="block text-sm font-semibold text-gray-01">
          진행 중 프로필 입력
          <input
            defaultValue="초기닉네임"
            className="mt-1 block rounded border border-slate-300 px-3 py-2 text-sm text-gray-01"
          />
        </label>
        <button
          type="button"
          onClick={() => {
            gateState.failUserMe503 = true
            setSsrState({ status: "authenticated", userId: 1 })
          }}
        >
          동일 소유자 재확인 503 발생
        </button>
        <button
          type="button"
          onClick={() => {
            gateState.failUserMe503 = false
            setSsrOwnerLabel("미검증SSR본문")
            setSsrState({ status: "unverified" })
          }}
        >
          미검증 SSR 본문 전달
        </button>
        <button
          type="button"
          onClick={() => {
            gateState.failUserMe503 = false
            setSsrOwnerLabel("계정B서버본문")
            setSsrState({ status: "authenticated", userId: 2 })
          }}
        >
          타 계정 SSR 본문 전달
        </button>
      </main>
    </MypageAuthGate>
  )
}

export const AllowedGatePreservesDraftOnTransient503AndBlocksSwitchedSsrProps: Story = {
  parameters: {
    msw: { handlers: createGateHandlers("cross-tab-account-switch") },
  },
  render: () => <DynamicSsrPropsHarness />,
  /** 열린 마이페이지에서 재확인 503이 나도 작성 중 입력을 보존하며, 타 계정 SSR props가 도착하면 렌더 단계에서 즉시 본문을 차단한다. */
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(
      await canvas.findByRole("heading", { name: "계정A본문" })
    ).toBeVisible()
    const draftInput = canvas.getByLabelText("진행 중 프로필 입력")
    await userEvent.clear(draftInput)
    await userEvent.type(draftInput, "유실되면안되는입력")

    await userEvent.click(
      canvas.getByRole("button", { name: "동일 소유자 재확인 503 발생" })
    )
    await waitFor(() => {
      expect(gateState.userAttempts).toBeGreaterThanOrEqual(2)
    })
    expect(canvas.getByLabelText("진행 중 프로필 입력")).toHaveValue(
      "유실되면안되는입력"
    )

    await userEvent.click(
      canvas.getByRole("button", { name: "타 계정 SSR 본문 전달" })
    )
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "로그인 계정이 변경되었습니다"
    )
    expect(
      canvas.queryByRole("heading", { name: "계정B서버본문" })
    ).not.toBeInTheDocument()
  },
}

export const AllowedGateBlocksUnverifiedSsrPropsWhilePreservingSameRouteDraft: Story = {
  parameters: {
    msw: { handlers: createGateHandlers("cross-tab-account-switch") },
  },
  render: () => <DynamicSsrPropsHarness />,
  /** 동일 하위 경로에서 SSR 일시 실패(unverified)와 미검증 새 본문이 전달되면 새 미검증 본문은 노출하지 않으면서 기존 작성 중 입력은 언마운트 없이 보존한다. */
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await expect(
      await canvas.findByRole("heading", { name: "계정A본문" })
    ).toBeVisible()
    const draftInput = canvas.getByLabelText("진행 중 프로필 입력")
    await userEvent.clear(draftInput)
    await userEvent.type(draftInput, "보존되어야하는초안")

    await userEvent.click(
      canvas.getByRole("button", { name: "미검증 SSR 본문 전달" })
    )
    expect(
      canvas.queryByRole("heading", { name: "미검증SSR본문" })
    ).not.toBeInTheDocument()
    expect(canvas.getByRole("heading", { name: "계정A본문" })).toBeVisible()
    expect(canvas.getByLabelText("진행 중 프로필 입력")).toHaveValue(
      "보존되어야하는초안"
    )
    await waitFor(() => {
      expect(getRouter().refresh).toHaveBeenCalled()
    })
  },
}

/** 레이아웃은 계정 A(1)로 재사용된 채 하위 라우트 경로와 children만 교체되는 App Router 소프트 내비게이션 하네스 */
function ReusedLayoutChildRouteHarness() {
  const [routeSlotLabel, setRouteSlotLabel] = useState("내프로젝트모음_계정A")

  return (
    <MypageAuthGate initialSsrAuthState={{ status: "authenticated", userId: 1 }}>
      <main className="space-y-4 p-8">
        <h1 className="text-xl font-bold text-gray-01">{routeSlotLabel}</h1>
        <button
          type="button"
          onClick={() => {
            gateState.activeUserId = 2
            usePathname.mockReturnValue("/mypage/settings")
            setRouteSlotLabel("설정페이지_계정B프로필")
          }}
        >
          계정 전환 직후 설정 탭 이동
        </button>
      </main>
    </MypageAuthGate>
  )
}

export const ChildRouteNavigationWithReusedLayoutBlocksSwitchedAccountChildren: Story = {
  parameters: {
    msw: { handlers: createGateHandlers("cross-tab-account-switch") },
    nextjs: {
      appDirectory: true,
      navigation: { pathname: "/mypage/projects" },
    },
  },
  render: () => <ReusedLayoutChildRouteHarness />,
  /** 레이아웃이 계정 A(1)로 유지된 상태에서 계정 B(2) 쿠키로 하위 경로(/mypage/settings)가 교체되어도 B의 설정 본문을 절대 노출하지 않고 계정 변경 안내로 전환한다. */
  play: async ({ canvasElement }) => {
    usePathname.mockReturnValue("/mypage/projects")
    const canvas = within(canvasElement)
    await expect(
      await canvas.findByRole("heading", { name: "내프로젝트모음_계정A" })
    ).toBeVisible()

    await userEvent.click(
      canvas.getByRole("button", { name: "계정 전환 직후 설정 탭 이동" })
    )
    expect(
      canvas.queryByRole("heading", { name: "설정페이지_계정B프로필" })
    ).not.toBeInTheDocument()
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "로그인 계정이 변경되었습니다"
    )
    expect(
      canvas.queryByRole("heading", { name: "설정페이지_계정B프로필" })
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
