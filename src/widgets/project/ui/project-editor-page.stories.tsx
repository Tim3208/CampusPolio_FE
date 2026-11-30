import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { getRouter } from "@storybook/nextjs-vite/navigation.mock";
import { http, HttpResponse } from "msw";
import { expect, userEvent, waitFor, within } from "storybook/test";
import type { ProjectDetail, ProjectFile } from "@/entities/project";
import type { User } from "@/entities/user";
import { notifyAuthSessionAuthenticated } from "@/shared/api";
import { ProjectEditorPage } from "./project-editor-page";

const initialOwnerUser: User = {
  id: 808,
  email: "owner@example.ac.kr",
  isVerified: false,
};

const initialProjectFixture: ProjectDetail = {
  projectId: 4808,
  title: "SSR 초기값이 전달된 프로젝트",
  description: "SSR에서 이미 조회해 중복 호출 없이 전달된 설명입니다.",
  content: "## 초기 본문\n\nSSR 조회 데이터가 그대로 표시됩니다.",
  thumbnailUrl: "https://cdn.campuspolio.example/permanent/cover.png",
  tags: ["SSR", "OWNER"],
  users: [{ userId: 808, name: "소유자 학생", role: "OWNER" }],
  files: [],
  viewCount: 10,
  likeCount: 2,
  isLiked: false,
  createdAt: "2026-10-26T09:00:00+09:00",
};

const initialFilesFixture: ProjectFile[] = [
  {
    fileId: 811,
    originalName: "초기복원파일.png",
    fileUrl: "https://s3.ap-northeast-2.amazonaws.com/campuspolio/811.png?X-Amz-Signature=mock",
    contentType: "image/png",
    fileSize: 65536,
  },
];

let observedApiRequests: string[] = [];

const ssrPageHandlers = [
  http.get("/api/projects/4808/files", ({ request }) => {
    const url = new URL(request.url);
    observedApiRequests.push(`${request.method} ${url.pathname}${url.search}`);
    return HttpResponse.json({ success: true, data: initialFilesFixture });
  }),
  http.all("/api/*", ({ request }) => {
    const url = new URL(request.url);
    observedApiRequests.push(`${request.method} ${url.pathname}${url.search}`);
    return HttpResponse.json(
      { success: false, code: "UNEXPECTED_DUPLICATE_CALL", message: "중복 호출 발생" },
      { status: 500 },
    );
  }),
];

const meta = {
  title: "Widgets/Project/ProjectEditorPage",
  component: ProjectEditorPage,
  parameters: {
    layout: "fullscreen",
    msw: { handlers: ssrPageHandlers },
    docs: {
      story: { inline: false, height: 760 },
      description: {
        component: "SSR에서 확인한 OWNER 초기 데이터 전달(중복 조회 방지), 파일 목록 조회 오류 복구, 권한·일시 오류 차단 화면을 조합하는 상위 편집 페이지 위젯입니다.",
      },
    },
  },
  args: {
    mode: "edit",
    projectId: 4808,
    initialUser: initialOwnerUser,
    initialProject: initialProjectFixture,
    initialFiles: initialFilesFixture,
  },
  /** 각 스토리 시작 전 API 호출 관찰 목록과 브라우저 세션 소유자를 초기화한다. */
  beforeEach() {
    observedApiRequests = [];
    notifyAuthSessionAuthenticated({
      actorId: initialOwnerUser.id,
      broadcast: false,
    });
    getRouter().push.mockClear();
  },
} satisfies Meta<typeof ProjectEditorPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const SsrHydratedOwnerEdit: Story = {
  parameters: {
    docs: {
      description: {
        story: "SSR 초기값이 전달된 경우 추가 /api/* 요청이 0회인지 직접 계수합니다.",
      },
    },
  },
  /** SSR 초기 상세·파일·사용자 데이터가 전달되면 추가 API 요청 0회로 즉시 편집 폼을 표시한다. */
  async play({ canvasElement }) {
    const canvas = within(canvasElement);
    await expect(canvas.getByLabelText("프로젝트 제목")).toHaveValue(initialProjectFixture.title);
    await expect(canvas.getByLabelText("프로젝트 요약 설명")).toHaveValue(initialProjectFixture.description);
    await expect(canvas.getByText("초기복원파일.png")).toBeVisible();
    await expect(observedApiRequests).toEqual([]);
  },
};

export const SsrHydratedFilesLoadError: Story = {
  args: {
    mode: "edit",
    projectId: 4808,
    initialUser: initialOwnerUser,
    initialProject: initialProjectFixture,
    initialFiles: undefined,
    initialFilesError: "일시적인 네트워크 오류로 파일 목록을 확인하지 못했습니다.",
  },
  parameters: {
    docs: {
      description: {
        story: "SSR 파일 조회 실패 시 빈 목록으로 위장하지 않고 재조회 버튼을 표시합니다.",
      },
    },
  },
  /** SSR 파일 목록 조회 실패 시 빈 목록 대신 명시적 오류와 재시도 버튼을 표시하고 재조회로 복구한다. */
  async play({ canvasElement }) {
    const canvas = within(canvasElement);
    await expect(canvas.getByText("파일 목록을 불러오지 못했습니다")).toBeVisible();
    await expect(canvas.queryByText("아직 업로드된 파일이 없습니다.")).not.toBeInTheDocument();
    await expect(observedApiRequests).toEqual([]);
    await userEvent.click(canvas.getByRole("button", { name: "파일 목록 다시 불러오기" }));
    await waitFor(() => expect(canvas.getByText("초기복원파일.png")).toBeVisible());
    await expect(observedApiRequests).toEqual(["GET /api/projects/4808/files"]);
  },
};

export const SsrHydratedFilesUnauthorized: Story = {
  args: {
    mode: "edit",
    projectId: 4808,
    initialUser: initialOwnerUser,
    initialProject: initialProjectFixture,
    initialFiles: undefined,
    initialFilesError: {
      status: 401,
      code: "UNAUTHORIZED",
      message: "로그인이 필요합니다.",
    },
  },
  parameters: {
    docs: {
      description: {
        story: "파일 목록 401 오류에서 현재 편집 경로를 유지하는 로그인 복귀 동작을 확인합니다.",
      },
    },
  },
  /** 파일 목록 조회가 401 UNAUTHORIZED일 때 편집 경로를 보존하는 로그인하기 버튼으로 연결된다. */
  async play({ canvasElement }) {
    const canvas = within(canvasElement);
    await expect(canvas.getByText("로그인이 만료되어 파일 목록을 불러오지 못했습니다")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "로그인하기" }));
    await expect(getRouter().push).toHaveBeenCalledWith("/login?next=%2Fprojects%2F4808%2Fedit");
  },
};

export const SsrHydratedFilesAuthCodeOnly: Story = {
  args: {
    mode: "edit",
    projectId: 4808,
    initialUser: initialOwnerUser,
    initialProject: initialProjectFixture,
    initialFiles: undefined,
    initialFilesError: {
      code: "ACCESS_TOKEN_EXPIRED",
      message: "세션이 만료되었습니다.",
    },
  },
  parameters: {
    docs: {
      description: {
        story: "status 없이 세분화된 인증 오류 코드만 전달된 경우에도 로그인 복귀 버튼을 노출합니다.",
      },
    },
  },
  /** status가 생략된 ACCESS_TOKEN_EXPIRED 코드에서도 로그인하기 복귀 동작이 활성화된다. */
  async play({ canvasElement }) {
    const canvas = within(canvasElement);
    await expect(canvas.getByText("로그인이 만료되어 파일 목록을 불러오지 못했습니다")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "로그인하기" }));
    await expect(getRouter().push).toHaveBeenCalledWith("/login?next=%2Fprojects%2F4808%2Fedit");
  },
};

export const SsrHydratedFilesForbidden: Story = {
  args: {
    mode: "edit",
    projectId: 4808,
    initialUser: initialOwnerUser,
    initialProject: initialProjectFixture,
    initialFiles: undefined,
    initialFilesError: {
      status: 403,
      code: "PROJECT_FORBIDDEN",
      message: "프로젝트 소유자만 파일 목록을 조회할 수 있습니다.",
    },
  },
  parameters: {
    docs: {
      description: {
        story: "파일 목록 403 PROJECT_FORBIDDEN 시 OWNER 전용 안내와 재조회 동작을 확인합니다.",
      },
    },
  },
  /** 파일 목록 조회가 403 PROJECT_FORBIDDEN일 때 OWNER 안내를 표시하고 재조회로 복구할 수 있다. */
  async play({ canvasElement }) {
    const canvas = within(canvasElement);
    await expect(canvas.getByText("프로젝트 소유자(OWNER)만 파일 목록을 관리할 수 있습니다")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "파일 목록 다시 불러오기" }));
    await waitFor(() => expect(canvas.getByText("초기복원파일.png")).toBeVisible());
    await expect(observedApiRequests).toEqual(["GET /api/projects/4808/files"]);
  },
};

export const SsrHydratedFilesNotFound: Story = {
  args: {
    mode: "edit",
    projectId: 4808,
    initialUser: initialOwnerUser,
    initialProject: initialProjectFixture,
    initialFiles: undefined,
    initialFilesError: {
      status: 404,
      code: "PROJECT_NOT_FOUND",
      message: "프로젝트를 찾을 수 없습니다.",
    },
  },
  parameters: {
    docs: {
      description: {
        story: "파일 목록 404 PROJECT_NOT_FOUND 시 대상 부재 안내와 재조회 동작을 확인합니다.",
      },
    },
  },
  /** 파일 목록 조회가 404 PROJECT_NOT_FOUND일 때 대상 부재 안내를 표시하고 재조회로 복구할 수 있다. */
  async play({ canvasElement }) {
    const canvas = within(canvasElement);
    await expect(canvas.getByText("프로젝트 또는 파일 대상을 찾을 수 없습니다")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "파일 목록 다시 불러오기" }));
    await waitFor(() => expect(canvas.getByText("초기복원파일.png")).toBeVisible());
    await expect(observedApiRequests).toEqual(["GET /api/projects/4808/files"]);
  },
};

export const ForbiddenAccess: Story = {
  args: {
    mode: "edit",
    projectId: 4808,
    accessIssue: {
      kind: "forbidden",
      title: "프로젝트 소유자만 수정할 수 있습니다",
      message: "프로젝트를 열람할 수 있더라도 정보 수정·발행·파일 관리는 소유자(OWNER)만 수행할 수 있습니다.",
    },
  },
  /** OWNER가 아닌 경우 편집 폼 컨트롤을 열지 않고 상세 보기와 모음 복귀 링크만 제공한다. */
  async play({ canvasElement }) {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("alert")).toHaveTextContent("프로젝트 소유자만 수정할 수 있습니다");
    await expect(canvas.queryByLabelText("프로젝트 제목")).not.toBeInTheDocument();
    await expect(canvas.getByRole("link", { name: "프로젝트 상세 보기" })).toHaveAttribute("href", "/projects/4808");
    await expect(canvas.getByRole("link", { name: "내 프로젝트 모음으로" })).toHaveAttribute("href", "/mypage/projects");
    await expect(observedApiRequests).toEqual([]);
  },
};

export const CrossTabAccountSwitchBlocksDraftSave: Story = {
  args: {
    mode: "create",
    projectId: undefined,
    initialUser: initialOwnerUser,
    initialProject: undefined,
    initialFiles: undefined,
  },
  parameters: {
    msw: {
      handlers: [
        http.get("/api/users/me", ({ request }) => {
          const url = new URL(request.url);
          observedApiRequests.push(`${request.method} ${url.pathname}`);
          return HttpResponse.json({
            success: true,
            data: {
              id: 999,
              email: "switched@example.ac.kr",
              universityVerified: true,
            },
          });
        }),
        http.all("/api/*", ({ request }) => {
          const url = new URL(request.url);
          observedApiRequests.push(`${request.method} ${url.pathname}`);
          return HttpResponse.json(
            { success: false, code: "UNEXPECTED_WRITE", message: "타 계정 저장 차단 실패" },
            { status: 500 },
          );
        }),
      ],
    },
    docs: {
      description: {
        story: "계정 A(808)로 연 작성 화면에서 브라우저 쿠키가 계정 B(999)로 바뀐 경우 초안 생성 요청을 전송하지 않고 로그인 확인 대화상자를 표시합니다.",
      },
    },
  },
  /** 초기 작성자(808)와 현재 세션 사용자(999)가 다르면 POST /api/projects를 호출하지 않고 입력 초안을 보존한 채 인증 대화상자를 띄운다. */
  async play({ canvasElement }) {
    const canvas = within(canvasElement);
    const titleInput = canvas.getByLabelText("프로젝트 제목");
    await userEvent.type(titleInput, "계정 A가 작성하던 새 프로젝트");
    await userEvent.click(canvas.getByRole("button", { name: "임시 저장" }));

    const body = within(canvasElement.ownerDocument.body);
    await expect(await body.findByText("로그인이 필요합니다")).toBeVisible();
    await expect(titleInput).toHaveValue("계정 A가 작성하던 새 프로젝트");
    await expect(observedApiRequests).toEqual(["GET /api/users/me"]);
  },
};

export const TemporaryAuthCheckError: Story = {
  args: {
    mode: "create",
    accessIssue: {
      kind: "temporary-error",
      title: "로그인 상태를 일시적으로 확인하지 못했습니다",
      message: "서버 응답이 지연되거나 오류가 발생했습니다. 잠시 후 다시 시도해주세요.",
      retryHref: "/projects/new",
    },
  },
  /** 401이 아닌 일시 오류에서는 로그인 강제 이동 대신 재시도와 목록 복귀를 안내한다. */
  async play({ canvasElement }) {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("alert")).toHaveTextContent("로그인 상태를 일시적으로 확인하지 못했습니다");
    await expect(canvas.queryByLabelText("프로젝트 제목")).not.toBeInTheDocument();
    await expect(canvas.getByRole("link", { name: "다시 시도" })).toHaveAttribute("href", "/projects/new");
    await expect(observedApiRequests).toEqual([]);
  },
};
