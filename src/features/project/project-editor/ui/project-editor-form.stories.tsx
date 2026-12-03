import { isEditorDocsEmbed } from "./rich-markdown-editor.story-helpers";
import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { createEvent, expect, fireEvent, userEvent, waitFor, within } from "storybook/test";
import { getRouter } from "@storybook/nextjs-vite/navigation.mock";
import { ScenarioControls, useScenarioReset } from "../../../../../.storybook/scenario-controls";
import { ProjectEditorForm } from "./project-editor-form";
import {
  createEditorPngFile,
  editorProject,
  editorProjectFiles,
  editorProjectId,
  editorScenarios,
  ephemeralSignedPreviewUrl,
  maxEditorFileBytes,
  permanentThumbnailFixture,
  publishableContentFixture,
  type EditorScenario,
} from "./project-editor-form.story-fixtures";
import {
  disposeEditorSession,
  editorHandlers,
  expectSavedRequests,
  fillEditorForPublish,
  getEditorFileInput,
  getEditorRequests,
  getEditorSnapshot,
  releaseEditorResponses,
  resetEditorSession,
  subscribeEditorRequests,
} from "./project-editor-form.story-helpers";

type FormArgs = { mode: "create" | "edit"; scenario: EditorScenario };
/** 폼 초기값/시나리오 전환과 명시적 초기화에서만 form 인스턴스를 바꾼다. */
function FormPlayground({ mode, scenario }: FormArgs) {
  const { instanceKey, reset } = useScenarioReset();
  const requests = useSyncExternalStore(subscribeEditorRequests, getEditorSnapshot, getEditorSnapshot);
  /** 명시적 초기화는 입력·파일·요청·라우터 기록을 함께 복원한다. */
  function resetForm() { resetEditorSession(scenario); reset(); }
  useLayoutEffect(() => { resetEditorSession(scenario); }, [mode, scenario]);
  useEffect(() => () => disposeEditorSession(), []);
  return <main className="mx-auto max-w-7xl p-4" data-scenario={scenario} data-mode={mode}>
    <h1 className="mb-4 text-2xl font-bold">프로젝트 편집</h1>
    <ScenarioControls onReset={resetForm}>
      <button type="button" className="rounded border px-3 py-2" onClick={releaseEditorResponses}>지연 응답 완료</button>
    </ScenarioControls>
    <ProjectEditorForm key={`${mode}:${scenario}:${instanceKey}`} mode={mode} projectId={mode === "edit" ? editorProjectId : undefined} />
    <details className="mt-6"><summary>로컬 MSW 요청 기록</summary><pre data-testid="editor-requests" className="whitespace-pre-wrap break-all">{requests}</pre></details>
  </main>;
}

const meta = {
  title: "Features/Project/ProjectEditorForm",
  component: FormPlayground,
  args: { mode: "create", scenario: "success" },
  argTypes: {
    mode: { control: "inline-radio", options: ["create", "edit"], description: "실제 제품의 create/edit props. 변경 시 새 폼으로 시작한다." },
    scenario: { control: "select", options: editorScenarios, description: "로컬 MSW 응답과 지연/오류. 변경 시 입력/요청을 초기화한다." },
  },
  parameters: {
    layout: "fullscreen", msw: { handlers: editorHandlers },
    docs: { story: { inline: false, height: "800px" }, description: { component: "백엔드 확정 계약(다섯 필드 전체 저장·단일 publish, OWNER 확인, 목적별 이미지 업로드 ?purpose=..., 대표 이미지 4,096자·프리사인드 자동 반영, 본문 Markdown 프리사인드 이미지 자동 삽입, 파일 목록 복원·서버 삭제, 로컬 blob/data 임시 URL 차단)을 적용한 ProjectEditorForm 스토리입니다." } },
  },
  /** 스토리/Controls 전환마다 독립된 요청·지연 세션을 사용한다. */
  beforeEach(context) {
    resetEditorSession(context.args.scenario);
    return disposeEditorSession;
  },
} satisfies Meta<FormArgs>;
export default meta;
type Story = StoryObj<typeof meta>;

const base = `/api/projects/${editorProjectId}`;
const editInitSequence = ["GET /api/users/me", `GET ${base}`, `GET ${base}/files`];

export const Playground: Story = {};

export const EditLoaded: Story = {
  args: { mode: "edit" },
  /** OWNER 본인 확인 후 기존 제목·독립 설명·본문·영구 썸네일·태그·서버 파일 목록을 복원하는지 확인한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await expect(await canvas.findByLabelText("프로젝트 제목")).toHaveValue(editorProject.title);
    await expect(canvas.getByLabelText("프로젝트 요약 설명")).toHaveValue(editorProject.description);
    await expect(canvas.getByLabelText("대표 이미지 주소")).toHaveValue(permanentThumbnailFixture);
    await expect(canvas.getByText(editorProjectFiles[0].originalName)).toBeVisible();
    await expect(canvas.getByText(editorProjectFiles[1].originalName)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "수정 저장" })).toBeEnabled();
  },
};

export const EditLoading: Story = {
  args: { mode: "edit", scenario: "load-pending" },
  /** 제어된 조회 지연 화면을 확인하고 자동으로 완료하지 않는다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    await expect(await within(canvasElement).findByText("프로젝트 정보를 불러오는 중입니다.")).toBeVisible();
  },
};

export const EditLoadError: Story = {
  args: { mode: "edit", scenario: "load-error" },
  /** 조회 실패 시 변경 컨트롤을 열지 않고 다시 시도·복귀 버튼을 제공한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await expect(await canvas.findByText("프로젝트 정보를 불러오지 못했습니다")).toBeVisible();
    await expect(canvas.queryByLabelText("프로젝트 제목")).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole("button", { name: "프로젝트 모음으로 돌아가기" }));
    await expect(getRouter().push).toHaveBeenCalledWith("/mypage/projects");
  },
};

export const EditNotFound: Story = {
  args: { mode: "edit", scenario: "load-not-found" },
  /** 404 PROJECT_NOT_FOUND에서 비공개 추론 없이 부재 문구와 다시 불러오기·복귀를 제공한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await expect(await canvas.findByText("대상을 찾을 수 없습니다")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "다시 불러오기" })).toBeEnabled();
    await expect(canvas.queryByLabelText("프로젝트 제목")).not.toBeInTheDocument();
  },
};

export const MemberCannotOpenEditor: Story = {
  args: { mode: "edit", scenario: "member-viewer" },
  /** 상세 조회가 가능한 MEMBER여도 OWNER가 아니면 변경 컨트롤을 열지 않는지 확인한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await expect(await canvas.findByText("프로젝트 소유자만 수정할 수 있습니다")).toBeVisible();
    await expect(canvas.queryByLabelText("프로젝트 제목")).not.toBeInTheDocument();
    await expect(canvas.queryByRole("button", { name: "수정 저장" })).not.toBeInTheDocument();
  },
};

export const Publish: Story = {
  /** 공개 create는 선행 PATCH 없이 POST /api/projects 후 단일 publish(다섯 키 포함)만 전송한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    await fillEditorForPublish(canvasElement);
    await userEvent.click(within(canvasElement).getByRole("button", { name: "등록하기" }));
    await expectSavedRequests(["POST /api/projects", `POST ${base}/publish`]);
    await expect(getEditorRequests()[0].body).toEqual({
      title: "새 프로젝트",
      description: publishableContentFixture,
    });
    await expect(getEditorRequests()[1].body).toEqual({
      title: "새 프로젝트",
      description: publishableContentFixture,
      content: publishableContentFixture,
      thumbnail: permanentThumbnailFixture,
      tags: [],
    });
  },
};

export const Draft: Story = {
  /** 썸네일과 태그가 없는 새 초안도 thumbnail: ""과 tags: []를 포함한 다섯 키 전체로 PATCH된다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await userEvent.type(canvas.getByLabelText("프로젝트 제목"), "임시 제목");
    await userEvent.click(canvas.getByRole("button", { name: "임시 저장" }));
    await expectSavedRequests(["POST /api/projects", `PATCH ${base}`]);
    await expect(getEditorRequests()[1].body).toEqual({
      title: "임시 제목",
      description: "",
      content: "",
      thumbnail: "",
      tags: [],
    });
  },
};

export const PrivateSave: Story = {
  /** 비공개 초안 저장 토글에서 폼 제출이 publish 없이 다섯 키 PATCH만 수행하는지 확인한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: /공개 등록/ }));
    await userEvent.click(canvas.getByRole("button", { name: "비공개 저장" }));
    await expect(canvas.getByLabelText("프로젝트 제목")).toHaveAttribute("aria-invalid", "true");
    await userEvent.type(canvas.getByLabelText("프로젝트 제목"), "비공개 제목");
    await userEvent.click(canvas.getByRole("button", { name: "비공개 저장" }));
    await expectSavedRequests(["POST /api/projects", `PATCH ${base}`]);
    await expect(getEditorRequests()[1].body).toEqual({
      title: "비공개 제목",
      description: "",
      content: "",
      thumbnail: "",
      tags: [],
    });
  },
};

export const EditSave: Story = {
  args: { mode: "edit" },
  /** 제목만 수정한 기존 글 저장 시 기존 독립 설명·본문·영구 썸네일·태그가 손실 없이 그대로 보존된다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    const titleInput = await canvas.findByDisplayValue(editorProject.title);
    await userEvent.clear(titleInput);
    await userEvent.type(titleInput, "수정된 캠퍼스 기록");
    await userEvent.click(canvas.getByRole("button", { name: "수정 저장" }));
    await expectSavedRequests([...editInitSequence, `PATCH ${base}`]);
    await expect(getEditorRequests().at(-1)?.body).toEqual({
      title: "수정된 캠퍼스 기록",
      description: editorProject.description,
      content: editorProject.content,
      thumbnail: permanentThumbnailFixture,
      tags: editorProject.tags,
    });
  },
};

export const UnrestorableOriginBlocked: Story = {
  args: { mode: "edit", scenario: "ephemeral-origin" },
  /** 본문에 브라우저 로컬 임시 주소(blob/data)가 남아 저장할 수 없는 기존 글은 전체 저장 요청 전에 멈추고 안내한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await canvas.findByDisplayValue(editorProject.title);
    await expect(canvas.getByText(/임시 표시용 이미지 URL이 감지되어/)).toBeVisible();
    const requestCountBeforeSave = getEditorRequests().length;
    await userEvent.click(canvas.getByRole("button", { name: "수정 저장" }));
    await expect(canvas.getByRole("status")).toHaveTextContent(/본문에 브라우저 임시 주소\(blob\/data\)가 포함되어 있어/);
    await expect(getEditorRequests()).toHaveLength(requestCountBeforeSave);
    await expect(getRouter().push).not.toHaveBeenCalled();
  },
};

export const EditPresignedThumbnailSaved: Story = {
  args: { mode: "edit", scenario: "presigned-thumbnail-origin" },
  /** 조회 응답의 대표 이미지와 본문 이미지가 모두 S3 프리사인드 URL이어도 경고 없이 기존 값을 보존하며 수정 저장(PATCH)에 성공한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    const title = await canvas.findByDisplayValue(editorProject.title);
    await expect(canvas.queryByText(/임시 표시용 이미지 URL이 감지되어/)).not.toBeInTheDocument();
    await expect(canvas.getByLabelText("대표 이미지 주소")).toHaveValue(ephemeralSignedPreviewUrl);
    await userEvent.clear(title);
    await userEvent.type(title, "프리사인드 썸네일 보존 수정");
    await userEvent.click(canvas.getByRole("button", { name: "수정 저장" }));
    await expectSavedRequests([...editInitSequence, `PATCH ${base}`]);
    await expect(getEditorRequests().at(-1)?.body).toEqual({
      title: "프리사인드 썸네일 보존 수정",
      description: editorProject.description,
      content: `기존 본문에도 S3 프리사인드 이미지가 포함되어 있습니다. ![기존 본문 이미지](${ephemeralSignedPreviewUrl})`,
      thumbnail: ephemeralSignedPreviewUrl,
      tags: editorProject.tags,
    });
  },
};

export const ThumbnailUploadPublish: Story = {
  /** 대표 이미지 파일 업로드(?purpose=THUMBNAIL)만으로 주소가 자동 반영되어 외부 URL 수동 입력 없이 공개 등록(publish)에 성공한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await userEvent.type(canvas.getByLabelText("프로젝트 제목"), "업로드 대표 이미지 발행");
    const editor = canvas.getByRole("textbox", { name: "프로젝트 본문" });
    await userEvent.click(editor);
    await userEvent.type(editor, publishableContentFixture);
    await userEvent.upload(
      getEditorFileInput(canvasElement, "thumbnail"),
      new File(["jpeg-bytes"], "대표커버.jpeg", { type: "image/jpeg" }),
    );
    const expectedThumbnailUrl = `${ephemeralSignedPreviewUrl}&uploaded=900&name=${encodeURIComponent("대표커버.jpeg")}`;
    await waitFor(() =>
      expect(canvas.getByLabelText("대표 이미지 주소")).toHaveValue(expectedThumbnailUrl),
    );
    await userEvent.click(canvas.getByRole("button", { name: "등록하기" }));
    await expectSavedRequests([
      "POST /api/projects",
      `POST ${base}/files?purpose=THUMBNAIL`,
      `POST ${base}/publish`,
    ]);
    await expect(getEditorRequests().at(-1)?.body).toMatchObject({
      title: "업로드 대표 이미지 발행",
      thumbnail: expectedThumbnailUrl,
    });
  },
};

export const Validation: Story = {
  /** 제목 trim 기준 255/256자(선행 공백 붙여넣기 무절단 포함), 설명 1,000/1,001자, 썸네일 누락·불완전 URL(`https://`)·4,096/4,097자, 본문 공백 제외 29/30자 경계를 요청 직전 검사한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "임시 저장" }));
    await expect(canvas.getByLabelText("프로젝트 제목")).toHaveAttribute("aria-invalid", "true");

    const title = canvas.getByLabelText("프로젝트 제목");
    await userEvent.click(title);
    await userEvent.paste("가".repeat(256));
    await userEvent.click(canvas.getByRole("button", { name: "임시 저장" }));
    await expect(title).toHaveAttribute("aria-invalid", "true");
    await expect(getEditorRequests()).toHaveLength(0);

    // 선행·후행 공백과 함께 붙여넣은 255자 제목은 원시 길이 때문에 끝 글자가 잘리지 않고 trim 기준 255자로 보존된다.
    await userEvent.clear(title);
    await userEvent.click(title);
    const paddedValidTitle = `   ${"가".repeat(255)}  `;
    await userEvent.paste(paddedValidTitle);
    await expect(title).toHaveValue(paddedValidTitle);

    const description = canvas.getByLabelText("프로젝트 요약 설명");
    await userEvent.clear(description);
    await userEvent.click(description);
    await userEvent.paste("설".repeat(1001));
    await userEvent.click(canvas.getByRole("button", { name: "임시 저장" }));
    await expect(description).toHaveAttribute("aria-invalid", "true");
    await userEvent.clear(description);
    await userEvent.click(description);
    await userEvent.paste("설".repeat(1000));

    const editor = canvas.getByRole("textbox", { name: "프로젝트 본문" });
    await userEvent.click(editor);
    await userEvent.type(editor, `${"가".repeat(29)}   `);
    await userEvent.click(canvas.getByRole("button", { name: "등록하기" }));
    await expect(canvas.getByRole("status")).toHaveTextContent("공개 등록하려면 본문을 공백 제외 최소 30자 이상 작성해주세요.");

    await userEvent.type(editor, "나");
    await userEvent.click(canvas.getByRole("button", { name: "등록하기" }));
    await expect(canvas.getByLabelText("대표 이미지 주소")).toHaveAttribute("aria-invalid", "true");

    const thumbnailInput = canvas.getByLabelText("대표 이미지 주소");
    await userEvent.click(thumbnailInput);
    await userEvent.paste("https://");
    await userEvent.click(canvas.getByRole("button", { name: "등록하기" }));
    await expect(thumbnailInput).toHaveAttribute("aria-invalid", "true");
    await expect(getEditorRequests()).toHaveLength(0);

    await userEvent.clear(thumbnailInput);
    await userEvent.click(thumbnailInput);
    await userEvent.paste("https://example.com/" + "a".repeat(4077));
    await userEvent.click(canvas.getByRole("button", { name: "등록하기" }));
    await expect(thumbnailInput).toHaveAttribute("aria-invalid", "true");
    await expect(getEditorRequests()).toHaveLength(0);

    await userEvent.clear(thumbnailInput);
    await userEvent.click(thumbnailInput);
    await userEvent.paste(permanentThumbnailFixture);
    await userEvent.click(canvas.getByRole("button", { name: "등록하기" }));
    await expectSavedRequests(["POST /api/projects", `POST ${base}/publish`]);
    await expect(getEditorRequests().at(-1)?.body).toMatchObject({
      title: "가".repeat(255),
      thumbnail: permanentThumbnailFixture,
    });
  },
};

export const TagsBoundary: Story = {
  /** 태그 각 10/11자 경계, 공백·# 정리, 중복 예방, 최대 10개/11번째 차단을 실제 입력으로 확인한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    const input = canvas.getByLabelText("새 태그 입력");
    await userEvent.type(input, "열한글자초과태그입니당{Enter}");
    await expect(canvas.getByRole("status")).toHaveTextContent("태그는 각 10자 이하로 입력해주세요.");
    await expect(canvas.queryAllByRole("button", { name: /태그 삭제/ })).toHaveLength(0);
    await userEvent.clear(input);
    await userEvent.type(input, "정확히열글자태그임요{Enter}");
    await expect(canvas.getByRole("button", { name: /정확히열글자태그임요 태그 삭제/ })).toBeVisible();
    await userEvent.type(input, "  #정확히열글자태그임요  {Enter}");
    await expect(canvas.getAllByRole("button", { name: /태그 삭제/ })).toHaveLength(1);
    for (let i = 1; i < 10; i++) await userEvent.type(input, `태그${i}{Enter}`);
    await userEvent.type(input, "열한번째{Enter}");
    await expect(canvas.getAllByRole("button", { name: /태그 삭제/ })).toHaveLength(10);
    await expect(canvas.getByRole("status")).toHaveTextContent("태그는 최대 10개까지 추가할 수 있습니다.");
    await userEvent.click(canvas.getByRole("button", { name: /정확히열글자태그임요 태그 삭제/ }));
    await expect(canvas.getAllByRole("button", { name: /태그 삭제/ })).toHaveLength(9);
  },
};

export const Saving: Story = {
  args: { scenario: "save-pending" },
  /** 단일 publish 대기 동안 중복 제출이 차단되고 응답 완료 후 목록으로 이동하는지 확인한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await fillEditorForPublish(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "등록하기" }));
    await waitFor(() => expect(getEditorRequests()).toHaveLength(2));
    await expect(canvas.getByRole("button", { name: "등록 중..." })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "임시 저장" })).toBeDisabled();
    await expect(getRouter().push).not.toHaveBeenCalled();
    await userEvent.click(canvas.getByRole("button", { name: "지연 응답 완료" }));
    await expectSavedRequests(["POST /api/projects", `POST ${base}/publish`]);
  },
};

export const Unauthorized: Story = {
  args: { scenario: "unauthorized" },
  /** 401 UNAUTHORIZED 시 로그인 안내와 복귀 경로를 표시하고 자동 재시도하지 않는다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    await fillEditorForPublish(canvasElement);
    await userEvent.click(within(canvasElement).getByRole("button", { name: "등록하기" }));
    const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog", { name: "로그인이 필요합니다" });
    await userEvent.click(within(dialog).getByRole("button", { name: "로그인하기" }));
    await expect(getRouter().push).toHaveBeenCalledWith("/login?next=%2Fprojects%2Fnew");
  },
};

export const UnverifiedDraftAllowed: Story = {
  args: { scenario: "unverified" },
  /** 미인증 로그인 사용자도 대학 인증 없이 초안 생성과 PATCH 저장이 가능한지 확인한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await userEvent.type(canvas.getByLabelText("프로젝트 제목"), "미인증 초안 작업");
    await userEvent.click(canvas.getByRole("button", { name: "임시 저장" }));
    await expectSavedRequests(["POST /api/projects", `PATCH ${base}`]);
  },
};

export const Unverified: Story = {
  args: { scenario: "unverified" },
  /** 미인증 사용자의 발행 403 PROJECT_PUBLISH_FORBIDDEN에서 같은 초안 ID로 저장 후 인증 경로로 이동한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    await fillEditorForPublish(canvasElement);
    await userEvent.click(within(canvasElement).getByRole("button", { name: "등록하기" }));
    const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog", { name: "학교 이메일 인증이 필요합니다" });
    await userEvent.click(within(dialog).getByRole("button", { name: "학교 이메일 인증하기" }));
    await expectSavedRequests(
      ["POST /api/projects", `POST ${base}/publish`, `PATCH ${base}`],
      `/verify-email?next=%2Fprojects%2F${editorProjectId}%2Fedit`,
    );
  },
};

export const ForbiddenEdit: Story = {
  args: { mode: "edit", scenario: "forbidden" },
  /** 쓰기 직전 권한이 바뀐 403 PROJECT_FORBIDDEN에서는 이메일 인증 버튼 없이 OWNER 전용 안내만 표시한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await canvas.findByDisplayValue(editorProject.title);
    await userEvent.click(canvas.getByRole("button", { name: "수정 저장" }));
    const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog", { name: "소유자 전용 작업입니다" });
    await expect(within(dialog).queryByRole("button", { name: /인증/ })).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "확인" }));
    await expect(getRouter().push).not.toHaveBeenCalled();
  },
};

export const NotFoundWrite: Story = {
  args: { mode: "edit", scenario: "not-found-write" },
  /** 저장 도중 대상이 사라진 404 PROJECT_NOT_FOUND에서 부재 안내를 표시하고 입력을 보존한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await canvas.findByDisplayValue(editorProject.title);
    await userEvent.click(canvas.getByRole("button", { name: "수정 저장" }));
    const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog", { name: "대상을 찾을 수 없습니다" });
    await userEvent.click(within(dialog).getByRole("button", { name: "확인" }));
    await expect(canvas.getByLabelText("프로젝트 제목")).toHaveValue(editorProject.title);
  },
};

export const SaveError: Story = {
  args: { scenario: "save-error" },
  /** 5xx 서버 오류에서 인증 문제로 단정하지 않고 입력과 생성된 초안 ID를 유지한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await fillEditorForPublish(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "등록하기" }));
    const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog", { name: "요청을 처리하지 못했습니다" });
    await userEvent.click(within(dialog).getByRole("button", { name: "확인" }));
    await expect(canvas.getByText(`작업 중인 프로젝트 ID: #${editorProjectId}`)).toBeVisible();
    await expect(getRouter().push).not.toHaveBeenCalled();
  },
};

export const Retry: Story = {
  args: { scenario: "retry" },
  /** 초안 생성 성공 후 publish만 실패했을 때 재시도 시 새 초안을 중복 생성하지 않고 같은 ID로 재요청한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await fillEditorForPublish(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "등록하기" }));
    const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "확인" }));
    await expect(canvas.getByLabelText("프로젝트 제목")).toHaveValue("  새 프로젝트  ");
    await userEvent.click(canvas.getByRole("button", { name: "등록하기" }));
    await expectSavedRequests(["POST /api/projects", `POST ${base}/publish`, `POST ${base}/publish`]);
  },
};

export const FilesAllowed: Story = {
  /** 목적별 query(?purpose=CONTENT_IMAGE / THUMBNAIL), 동일 이름 다른 숫자 fileId, 서버 DELETE를 확인한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await userEvent.upload(
      getEditorFileInput(canvasElement, "asset"),
      [
        createEditorPngFile("같은이름.png"),
        createEditorPngFile("같은이름.png"),
        new File(["jpg-bytes"], "발표자료.jpg", { type: "image/jpeg" }),
      ],
    );
    await waitFor(() => expect(canvas.getAllByText("같은이름.png")).toHaveLength(2));
    await expect(await canvas.findByText("발표자료.jpg")).toBeVisible();
    await userEvent.upload(
      getEditorFileInput(canvasElement, "thumbnail"),
      new File(["jpeg-bytes"], "대표이미지.jpeg", { type: "image/jpeg" }),
    );
    await waitFor(() => expect(canvas.getByText(/업로드된 대표 이미지 미리보기: 대표이미지\.jpeg/)).toBeVisible());
    const uploadedThumbnailUrl = `${ephemeralSignedPreviewUrl}&uploaded=903&name=${encodeURIComponent("대표이미지.jpeg")}`;
    await expect(canvas.getByLabelText("대표 이미지 주소")).toHaveValue(uploadedThumbnailUrl);

    const requests = getEditorRequests();
    await expect(requests.filter(({ path }) => path === "/api/projects")).toHaveLength(1);
    const uploads = requests.filter(({ path }) => path === `${base}/files`);
    await expect(uploads.map(({ search }) => search)).toEqual([
      "?purpose=CONTENT_IMAGE",
      "?purpose=CONTENT_IMAGE",
      "?purpose=CONTENT_IMAGE",
      "?purpose=THUMBNAIL",
    ]);
    for (const upload of uploads) {
      await expect(upload.contentType).toContain("multipart/form-data; boundary=");
      await expect(upload.body).toMatchObject({ fields: ["file"] });
    }

    await userEvent.click(canvas.getByRole("button", { name: "같은이름.png (#900) 제거" }));
    await waitFor(() => expect(canvas.queryByRole("button", { name: "같은이름.png (#900) 제거" })).not.toBeInTheDocument());
    await expect(canvas.getByRole("button", { name: "같은이름.png (#901) 제거" })).toBeVisible();
    await expect(canvas.getByLabelText("대표 이미지 주소")).toHaveValue(uploadedThumbnailUrl);
    await expect(getEditorRequests().at(-1)).toMatchObject({
      method: "DELETE",
      path: "/api/projects/files/900",
      search: "",
    });

    await userEvent.click(canvas.getByRole("button", { name: "대표이미지.jpeg (#903) 제거" }));
    await waitFor(() => expect(canvas.queryByRole("button", { name: "대표이미지.jpeg (#903) 제거" })).not.toBeInTheDocument());
    await expect(canvas.getByLabelText("대표 이미지 주소")).toHaveValue("");
  },
};

export const FileSizeBoundary: Story = {
  /** 작은 fixture에 크기 속성만 지정해 100MB(104,857,600B) 통과와 +1 byte 사전 차단을 검증한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    const exactBoundaryFile = createEditorPngFile("정확한상한.png");
    Object.defineProperty(exactBoundaryFile, "size", { value: maxEditorFileBytes });
    await userEvent.upload(getEditorFileInput(canvasElement, "asset"), exactBoundaryFile);
    await waitFor(() => expect(canvas.getByText("정확한상한.png")).toBeVisible());

    const countBeforeOverflow = getEditorRequests().length;
    const overflowFile = createEditorPngFile("상한초과.png");
    Object.defineProperty(overflowFile, "size", { value: maxEditorFileBytes + 1 });
    await userEvent.upload(getEditorFileInput(canvasElement, "asset"), overflowFile);
    await expect(canvas.getByText("상한초과.png은 최대 100MB를 초과했습니다.")).toBeVisible();
    await expect(getEditorRequests()).toHaveLength(countBeforeOverflow);
  },
};

export const UnsupportedFiles: Story = {
  /** 비허용 확장자(PDF/TXT/GIF)와 확장자·MIME 불일치를 전송 전에 차단하는지 확인한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await userEvent.upload(
      getEditorFileInput(canvasElement, "asset"),
      new File(["pdf"], "문서.pdf", { type: "application/pdf" }),
      { applyAccept: false },
    );
    await expect(canvas.getByText(/문서\.pdf은 지원하지 않는 파일 형식입니다/)).toBeVisible();

    await userEvent.upload(
      getEditorFileInput(canvasElement, "asset"),
      new File(["not-a-png"], "위장파일.png", { type: "text/plain" }),
      { applyAccept: false },
    );
    await expect(canvas.getByText("위장파일.png의 파일 확장자와 제공된 형식(text/plain)이 일치하지 않습니다.")).toBeVisible();

    await userEvent.upload(
      getEditorFileInput(canvasElement, "inline"),
      new File(["wrong-mime"], "교차형식.jpg", { type: "image/png" }),
      { applyAccept: false },
    );
    await expect(canvas.getByText("교차형식.jpg의 파일 확장자와 제공된 형식(image/png)이 일치하지 않습니다.")).toBeVisible();
    await expect(getEditorRequests()).toHaveLength(0);
  },
};

export const PartialUploadAndDeleteRetry: Story = {
  args: { mode: "edit", scenario: "delete-retry" },
  /** 다중 업로드 중 뒤 파일 사전검사 실패 시 앞 성공 유지와 서버 삭제 실패 후 재시도 성공을 확인한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await canvas.findByDisplayValue(editorProject.title);

    await userEvent.upload(
      getEditorFileInput(canvasElement, "asset"),
      [
        createEditorPngFile("첫번째성공.png"),
        new File(["bad"], "두번째실패.txt", { type: "text/plain" }),
      ],
      { applyAccept: false },
    );
    await waitFor(() => expect(canvas.getByText("첫번째성공.png")).toBeVisible());
    await expect(canvas.getByText(/앞선 1개 파일은 목록에 반영되었습니다/)).toBeVisible();

    const deleteButton = canvas.getByRole("button", { name: `${editorProjectFiles[0].originalName} (#701) 제거` });
    await userEvent.click(deleteButton);
    const errorDialog = await within(canvasElement.ownerDocument.body).findByRole("dialog", { name: "요청을 처리하지 못했습니다" });
    await userEvent.click(within(errorDialog).getByRole("button", { name: "확인" }));
    await expect(canvas.getByText(editorProjectFiles[0].originalName)).toBeVisible();

    await userEvent.click(canvas.getByRole("button", { name: `${editorProjectFiles[0].originalName} (#701) 제거` }));
    await waitFor(() => expect(canvas.queryByText(editorProjectFiles[0].originalName)).not.toBeInTheDocument());
  },
};

export const ServerPartialUploadError: Story = {
  args: { mode: "edit", scenario: "partial-upload-error" },
  /** 두 유효 PNG 파일 업로드 중 서버에서 두 번째 요청이 실패했을 때 첫 파일은 목록에 유지되고 실패 안내가 표시된다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await canvas.findByDisplayValue(editorProject.title);

    await userEvent.upload(
      getEditorFileInput(canvasElement, "asset"),
      [
        createEditorPngFile("서버첫번째성공.png"),
        createEditorPngFile("서버두번째실패.png"),
      ],
    );

    const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog", { name: "요청을 처리하지 못했습니다" });
    await userEvent.click(within(dialog).getByRole("button", { name: "확인" }));
    await expect(canvas.getByText("서버첫번째성공.png")).toBeVisible();
    await expect(canvas.queryByText("서버두번째실패.png")).not.toBeInTheDocument();
    await expect(canvas.getByRole("status")).toHaveTextContent("앞선 1개 파일은 업로드되어 목록에 유지됩니다.");
    await expect(
      getEditorRequests().filter(({ method, path }) => method === "POST" && path === `${base}/files`),
    ).toHaveLength(2);
  },
};

export const DeletePendingDuplicateClickDedup: Story = {
  args: { mode: "edit", scenario: "delete-pending" },
  /** DELETE 응답 대기 중 같은 파일 삭제 버튼을 중복 클릭해도 DELETE 요청은 정확히 1회만 전송된다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await canvas.findByDisplayValue(editorProject.title);
    const deleteButton = await canvas.findByRole("button", {
      name: `${editorProjectFiles[0].originalName} (#701) 제거`,
    });

    fireEvent.click(deleteButton);
    fireEvent.click(deleteButton);

    await waitFor(() =>
      expect(getEditorRequests().filter(({ method }) => method === "DELETE")).toHaveLength(1),
    );
    await expect(deleteButton).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "수정 저장" })).toBeDisabled();
    await expect(canvas.getByLabelText("대표 이미지 주소")).toBeDisabled();
    await userEvent.click(canvas.getByRole("button", { name: "지연 응답 완료" }));
    await waitFor(() =>
      expect(canvas.queryByText(editorProjectFiles[0].originalName)).not.toBeInTheDocument(),
    );
    await expect(canvas.getByRole("button", { name: "수정 저장" })).toBeEnabled();
    await expect(canvas.getByLabelText("대표 이미지 주소")).toBeEnabled();
    await expect(getEditorRequests().filter(({ method }) => method === "DELETE")).toHaveLength(1);
  },
};

export const DeleteNotFoundReloadPreservesInput: Story = {
  args: { mode: "edit", scenario: "delete-stale-not-found" },
  /** 다른 탭에서 이미 삭제된 파일로 DELETE 404가 반환될 때 편집 입력을 그대로 유지한 채 목록을 다시 불러와 정리한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    const titleInput = await canvas.findByDisplayValue(editorProject.title);

    await userEvent.clear(titleInput);
    await userEvent.type(titleInput, "다른 탭 삭제 후에도 유지할 제목");
    await userEvent.click(
      canvas.getByRole("button", { name: `${editorProjectFiles[0].originalName} (#701) 제거` }),
    );

    const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog", {
      name: "대상을 찾을 수 없습니다",
    });
    await userEvent.click(within(dialog).getByRole("button", { name: "파일 목록 다시 불러오기" }));

    await waitFor(() =>
      expect(canvas.queryByText(editorProjectFiles[0].originalName)).not.toBeInTheDocument(),
    );
    await expect(canvas.getByText(editorProjectFiles[1].originalName)).toBeVisible();
    await expect(titleInput).toHaveValue("다른 탭 삭제 후에도 유지할 제목");
    await expect(canvas.getByRole("button", { name: "파일 목록 새로고침" })).toBeEnabled();
  },
};

export const InlineImageKnownLimitation: Story = {
  parameters: { docs: { description: { story: "legacy 스토리 ID 유지. 본문 이미지 업로드(?purpose=CONTENT_IMAGE) 완료 후 대괄호 포함 파일명이 안전한 alt 텍스트로 자동 삽입되고 PATCH에 포함되며, 해당 파일을 삭제하면 본문 DOM과 후속 PATCH에서도 자동 제거되는지 검증한다." } } },
  /** 본문 이미지 업로드 자동 삽입, 대괄호 파일명 alt 정리, 삭제 시 본문 참조 정리까지 검증한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    const editor = canvas.getByRole("textbox", { name: "프로젝트 본문" });
    await userEvent.click(editor);
    await userEvent.type(editor, "프로젝트 설명입니다.");
    await userEvent.click(canvas.getByRole("button", { name: "이미지 삽입" }));
    await userEvent.upload(getEditorFileInput(canvasElement, "inline"), createEditorPngFile("결과[최종].png"));
    await waitFor(() => expect(canvas.getByText("결과[최종].png")).toBeVisible());
    const expectedInlineUrl = `${ephemeralSignedPreviewUrl}&uploaded=900&name=${encodeURIComponent("결과[최종].png")}`;
    await waitFor(() =>
      expect(within(editor).getByRole("img", { name: "결과최종.png" })).toHaveAttribute(
        "src",
        expectedInlineUrl,
      ),
    );
    await userEvent.type(canvas.getByLabelText("프로젝트 제목"), "본문 프리사인드 이미지 저장");
    await userEvent.click(canvas.getByRole("button", { name: "임시 저장" }));
    await expectSavedRequests([
      "POST /api/projects",
      `POST ${base}/files?purpose=CONTENT_IMAGE`,
      `PATCH ${base}`,
    ]);
    const savedBody = getEditorRequests().at(-1)?.body as Record<string, unknown>;
    await expect(savedBody).toMatchObject({
      title: "본문 프리사인드 이미지 저장",
      description: "프로젝트 설명입니다.",
      thumbnail: "",
      tags: [],
    });
    await expect(String(savedBody.content)).toContain(`![결과최종.png](${expectedInlineUrl})`);

    // 삽입된 이미지를 파일 목록에서 삭제하면 본문 에디터와 후속 PATCH에서도 참조가 제거된다.
    await userEvent.click(canvas.getByRole("button", { name: "결과[최종].png (#900) 제거" }));
    await waitFor(() => expect(canvas.queryByText("결과[최종].png")).not.toBeInTheDocument());
    await waitFor(() => expect(within(editor).queryByRole("img")).not.toBeInTheDocument());
    await userEvent.click(canvas.getByRole("button", { name: "임시 저장" }));
    await waitFor(() =>
      expect(getEditorRequests().filter(({ method }) => method === "PATCH")).toHaveLength(2),
    );
    const bodyAfterDelete = getEditorRequests().at(-1)?.body as Record<string, unknown>;
    await expect(String(bodyAfterDelete.content)).not.toContain(expectedInlineUrl);
    await expect(String(bodyAfterDelete.content)).toContain("프로젝트 설명입니다.");
  },
};

export const UploadPendingKnownLimitation: Story = {
  args: { scenario: "upload-pending" },
  parameters: { docs: { description: { story: "legacy 스토리 ID 유지. 업로드 대기 중 편집·저장 비활성과 응답 완료 뒤 본문 이미지 자동 삽입·후속 편집·PATCH 저장을 검증한다." } } },
  /** 지연 업로드 중 컨트롤 비활성화와 완료 후 본문 이미지 자동 삽입·후속 편집·PATCH 저장을 확인한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    const editor = canvas.getByRole("textbox", { name: "프로젝트 본문" });
    await userEvent.click(editor);
    await userEvent.type(editor, "기존 본문");
    await userEvent.click(canvas.getByRole("button", { name: "이미지 삽입" }));
    await userEvent.upload(getEditorFileInput(canvasElement, "inline"), createEditorPngFile("대기.png"));
    await waitFor(() => expect(getEditorRequests()).toHaveLength(2));
    await expect(editor).toHaveAttribute("contenteditable", "false");
    await expect(canvas.getByLabelText("대표 이미지 주소")).toBeDisabled();
    for (const name of ["제목 삽입", "굵게", "기울임", "목록 삽입", "링크 삽입", "이미지 삽입", "파일 선택", "대표 이미지 파일 업로드", "등록하기", "임시 저장"]) {
      await expect(canvas.getByRole("button", { name })).toBeDisabled();
    }
    await userEvent.click(canvas.getByRole("button", { name: "지연 응답 완료" }));
    await waitFor(() => expect(canvas.getByText("대기.png")).toBeVisible());
    const expectedInlineUrl = `${ephemeralSignedPreviewUrl}&uploaded=900&name=${encodeURIComponent("대기.png")}`;
    await waitFor(() => expect(within(editor).getByRole("img", { name: "대기.png" })).toHaveAttribute("src", expectedInlineUrl));
    await expect(editor).toHaveAttribute("contenteditable", "true");
    await userEvent.click(editor);
    await userEvent.type(editor, " 후속 편집");
    await userEvent.type(canvas.getByLabelText("프로젝트 제목"), "지연 업로드 저장");
    await userEvent.click(canvas.getByRole("button", { name: "임시 저장" }));
    await expectSavedRequests([
      "POST /api/projects",
      `POST ${base}/files?purpose=CONTENT_IMAGE`,
      `PATCH ${base}`,
    ]);
    const savedBody = getEditorRequests().at(-1)?.body as Record<string, unknown>;
    await expect(savedBody).toMatchObject({
      title: "지연 업로드 저장",
      description: "기존 본문 후속 편집",
      thumbnail: "",
      tags: [],
    });
    await expect(String(savedBody.content)).toContain(`![대기.png](${expectedInlineUrl})`);
    await expect(String(savedBody.content)).toContain("후속 편집");
  },
};

export const UploadError: Story = {
  args: { scenario: "upload-error" },
  /** 업로드 서버 실패 후 파일 목록은 비어 있고 초안 ID를 유지한 채 재시도 가능한지 확인한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await userEvent.upload(getEditorFileInput(canvasElement, "asset"), createEditorPngFile("실패.png"));
    const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog", { name: "요청을 처리하지 못했습니다" });
    await userEvent.click(within(dialog).getByRole("button", { name: "확인" }));
    await expect(canvas.getByText("아직 업로드된 파일이 없습니다.")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "등록하기" })).toBeEnabled();
    resetEditorSession("retry");
    await userEvent.upload(getEditorFileInput(canvasElement, "asset"), createEditorPngFile("재시도.png"));
    const retryDialog = await within(canvasElement.ownerDocument.body).findByRole("dialog");
    await userEvent.click(within(retryDialog).getByRole("button", { name: "확인" }));
    await userEvent.upload(getEditorFileInput(canvasElement, "asset"), createEditorPngFile("재시도.png"));
    await waitFor(() => expect(canvas.getByText("재시도.png")).toBeVisible());
    await expect(getEditorRequests().filter(({ path }) => path.endsWith("/files"))).toHaveLength(2);
  },
};

export const EditFilesLoadErrorAndRetry: Story = {
  args: { mode: "edit", scenario: "files-load-error-retry" },
  /** 파일 목록 조회 실패가 빈 목록으로 위장되지 않고 명시적 재조회 버튼으로 복구되는지 확인한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await canvas.findByDisplayValue(editorProject.title);
    await expect(await canvas.findByText("파일 목록을 불러오지 못했습니다")).toBeVisible();
    await expect(canvas.queryByText("아직 업로드된 파일이 없습니다.")).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole("button", { name: "파일 목록 다시 불러오기" }));
    await waitFor(() => expect(canvas.getByText(editorProjectFiles[0].originalName)).toBeVisible());
    await expect(canvas.getByText(editorProjectFiles[1].originalName)).toBeVisible();
  },
};

export const EditFilesUnauthorizedLoginRecovery: Story = {
  args: { mode: "edit", scenario: "files-load-unauthorized" },
  /** 브라우저 파일 목록 조회에서 401 UNAUTHORIZED가 반환되면 현재 편집 경로를 유지하는 로그인하기 동작을 제공한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await canvas.findByDisplayValue(editorProject.title);
    await expect(await canvas.findByText("로그인이 만료되어 파일 목록을 불러오지 못했습니다")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "로그인하기" }));
    await expect(getRouter().push).toHaveBeenCalledWith(`/login?next=%2Fprojects%2F${editorProjectId}%2Fedit`);
  },
};

export const EditFilesAuthRequiredLoginRecovery: Story = {
  args: { mode: "edit", scenario: "files-load-auth-required" },
  /** 세분화된 AUTH_REQUIRED 코드가 반환되어도 파일 패널에서 로그인 복귀 버튼을 동일하게 표시한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await canvas.findByDisplayValue(editorProject.title);
    await expect(await canvas.findByText("로그인이 만료되어 파일 목록을 불러오지 못했습니다")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "로그인하기" }));
    await expect(getRouter().push).toHaveBeenCalledWith(`/login?next=%2Fprojects%2F${editorProjectId}%2Fedit`);
  },
};

export const EditFilesExpiredTokenAutoRefreshed: Story = {
  args: { mode: "edit", scenario: "files-load-expired-refresh" },
  /** 파일 목록 조회가 ACCESS_TOKEN_EXPIRED일 때 자동 Refresh 후 1회 재시도해 목록을 복원한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await canvas.findByDisplayValue(editorProject.title);
    await expect(await canvas.findByText(editorProjectFiles[0].originalName)).toBeVisible();
    await expect(
      getEditorRequests().map(({ method, path }) => `${method} ${path}`),
    ).toEqual([
      "GET /api/users/me",
      `GET ${base}`,
      `GET ${base}/files`,
      "POST /api/auth/refresh",
      `GET ${base}/files`,
    ]);
  },
};

export const EditFilesForbiddenGuidanceAndRetry: Story = {
  args: { mode: "edit", scenario: "files-load-forbidden-retry" },
  /** 파일 목록 조회 403 PROJECT_FORBIDDEN에서 OWNER 권한 전용 안내를 표시하고 재조회로 복구한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await canvas.findByDisplayValue(editorProject.title);
    await expect(await canvas.findByText("프로젝트 소유자(OWNER)만 파일 목록을 관리할 수 있습니다")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "파일 목록 다시 불러오기" }));
    await waitFor(() => expect(canvas.getByText(editorProjectFiles[0].originalName)).toBeVisible());
  },
};

export const EditFilesNotFoundGuidanceAndRetry: Story = {
  args: { mode: "edit", scenario: "files-load-not-found-retry" },
  /** 파일 목록 조회 404 PROJECT_NOT_FOUND에서 대상 부재 전용 안내를 표시하고 재조회로 복구한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await canvas.findByDisplayValue(editorProject.title);
    await expect(await canvas.findByText("프로젝트 또는 파일 대상을 찾을 수 없습니다")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "파일 목록 다시 불러오기" }));
    await waitFor(() => expect(canvas.getByText(editorProjectFiles[0].originalName)).toBeVisible());
  },
};

export const EditFilesUnverifiedSaveDeferredUntilReload: Story = {
  args: { mode: "edit", scenario: "files-unverified-opaque-ephemeral" },
  /** 파일 목록 조회 실패 중에는 사용자 입력을 유지한 채 전체 PATCH를 보류(0회)하고, 재조회 복구 후 임시 URL 검증을 수행한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    const body = within(canvasElement.ownerDocument.body);
    const titleInput = await canvas.findByDisplayValue(editorProject.title);
    await expect(await canvas.findByText("파일 목록을 불러오지 못했습니다")).toBeVisible();

    await userEvent.clear(titleInput);
    await userEvent.type(titleInput, "파일 목록 확인 전 입력 보존 제목");
    await userEvent.click(canvas.getByRole("button", { name: "수정 저장" }));

    const deferDialog = await body.findByRole("dialog", { name: "파일 목록을 먼저 확인해주세요" });
    await expect(titleInput).toHaveValue("파일 목록 확인 전 입력 보존 제목");
    await expect(getEditorRequests().filter(({ method }) => method === "PATCH")).toHaveLength(0);
    await userEvent.click(within(deferDialog).getByRole("button", { name: "확인" }));

    // 재조회 성공 후 파일 목록이 복구되면 기존 입력을 유지한 채 정상 PATCH 저장이 진행된다.
    await userEvent.click(canvas.getByRole("button", { name: "파일 목록 다시 불러오기" }));
    await waitFor(() => expect(canvas.getByText("본문이미지.png")).toBeVisible());

    await userEvent.click(canvas.getByRole("button", { name: "수정 저장" }));
    await waitFor(() =>
      expect(getEditorRequests().filter(({ method }) => method === "PATCH")).toHaveLength(1),
    );
    await expect(getEditorRequests().at(-1)?.body).toMatchObject({
      title: "파일 목록 확인 전 입력 보존 제목",
      content:
        "기존 본문 ![본문 이미지](https://campuspolio-storage-2026.s3.ap-northeast-2.amazonaws.com/projects/42/content-909.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=1800&X-Amz-Signature=sig909)",
    });
  },
};

export const EditRawModeMixedLineEndingsSaved: Story = {
  args: { mode: "edit", scenario: "mixed-line-endings-content" },
  /** Markdown 원문 편집 모드에서 마지막 줄만 수정해 저장해도 변경하지 않은 줄의 CRLF와 LF 구분자가 PATCH 본문에 그대로 보존된다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await canvas.findByDisplayValue(editorProject.title);
    await canvas.findByText("셋째 줄 마지막 문단");

    await userEvent.click(canvas.getByRole("button", { name: "Markdown 원문 편집" }));
    const rawTextarea = canvas.getByRole("textbox", { name: "프로젝트 본문" }) as HTMLTextAreaElement;
    await userEvent.click(rawTextarea);
    rawTextarea.setSelectionRange(rawTextarea.value.length, rawTextarea.value.length);
    await userEvent.keyboard(" 원문보강");
    await userEvent.click(canvas.getByRole("button", { name: "수정 저장" }));

    await expectSavedRequests([...editInitSequence, `PATCH ${base}`]);
    await expect(getEditorRequests().at(-1)?.body).toEqual({
      title: editorProject.title,
      description: editorProject.description,
      content: "첫 줄 CRLF\r\n둘째 줄 LF\n셋째 줄 마지막 문단 원문보강",
      thumbnail: permanentThumbnailFixture,
      tags: editorProject.tags,
    });
  },
};

export const EditContentWhitespacePreserved: Story = {
  args: { mode: "edit", scenario: "whitespace-content" },
  /** 본문 일부를 수정하고 저장할 때 변경하지 않은 줄의 두 칸 줄바꿈·들여쓰기·연속 개행이 전송 JSON에 그대로 보존된다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await canvas.findByDisplayValue(editorProject.title);
    const lastParagraph = await canvas.findByText("세 줄 개행 뒤 마지막 문단");

    const range = document.createRange();
    range.selectNodeContents(lastParagraph);
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    await userEvent.keyboard(" 보강");
    await userEvent.click(canvas.getByRole("button", { name: "수정 저장" }));
    await expectSavedRequests([...editInitSequence, `PATCH ${base}`]);
    await expect(getEditorRequests().at(-1)?.body).toEqual({
      title: editorProject.title,
      description: editorProject.description,
      content: "첫 줄 두 칸 줄바꿈  \n    네 칸 들여쓰기 코드\n\n\n세 줄 개행 뒤 마지막 문단 보강",
      thumbnail: permanentThumbnailFixture,
      tags: editorProject.tags,
    });
  },
};

export const UnknownForbiddenPublishNoVerify: Story = {
  args: { scenario: "unknown-forbidden" },
  /** 코드가 없는 알 수 없는 403에서는 발행이어도 학교 이메일 인증 CTA를 띄우지 않는지 확인한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    await fillEditorForPublish(canvasElement);
    await userEvent.click(within(canvasElement).getByRole("button", { name: "등록하기" }));
    const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog", { name: "요청 권한을 확인해주세요" });
    await expect(within(dialog).queryByRole("button", { name: /인증/ })).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "확인" }));
    await expect(getRouter().push).not.toHaveBeenCalled();
  },
};

export const PublishContentImageInvalid: Story = {
  args: { scenario: "publish-content-image-invalid" },
  /** 발행 시 400 PROJECT_CONTENT_IMAGE_INVALID가 반환되면 본문 필드와 대화상자에서 삭제된 이미지 정리를 안내한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await fillEditorForPublish(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "등록하기" }));
    const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog", {
      name: "본문 이미지를 확인해주세요",
    });
    await expect(dialog).toHaveTextContent("초안은 그대로 유지되니");
    await userEvent.click(within(dialog).getByRole("button", { name: "확인" }));
    await expect(
      canvas.getByText(/본문에 삭제되었거나 사용할 수 없는 이미지가 포함되어 있어 공개 등록하지 않았습니다/),
    ).toBeVisible();
    await expect(getRouter().push).not.toHaveBeenCalled();
  },
};

export const EditThumbnailInvalid: Story = {
  args: { mode: "edit", scenario: "edit-thumbnail-invalid" },
  /** 수정 저장 시 400 PROJECT_THUMBNAIL_INVALID가 반환되면 대표 이미지 필드를 무효 표시하고 대화상자로 안내한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await canvas.findByDisplayValue(editorProject.title);
    await userEvent.click(canvas.getByRole("button", { name: "수정 저장" }));
    const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog", {
      name: "대표 이미지를 확인해주세요",
    });
    await expect(dialog).toHaveTextContent("새 대표 이미지를 업로드하거나");
    await userEvent.click(within(dialog).getByRole("button", { name: "확인" }));
    await expect(canvas.getByLabelText("대표 이미지 주소")).toHaveAttribute("aria-invalid", "true");
    await expect(
      canvas.getByText(/대표 이미지가 삭제되었거나 사용할 수 없는 주소입니다/),
    ).toBeVisible();
    await expect(getRouter().push).not.toHaveBeenCalled();
  },
};

export const ConcurrentDropSingleDraft: Story = {
  args: { scenario: "upload-pending" },
  /** 연속 드롭이 발생해도 동기 잠금으로 중복 초안 생성을 막고 단일 프로젝트 ID만 유지한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    const dropText = await canvas.findByText("클릭하거나 파일을 드래그하세요");
    const dropZone = dropText.closest("div");
    if (!dropZone) throw new Error("드롭 영역을 찾지 못했습니다.");

    const firstDropFile = createEditorPngFile("첫드롭.png");
    const secondDropFile = createEditorPngFile("연속두번째드롭.png");
    const firstDropEvent = createEvent.drop(dropZone);
    Object.defineProperty(firstDropEvent, "dataTransfer", {
      value: { files: [firstDropFile] },
    });
    const secondDropEvent = createEvent.drop(dropZone);
    Object.defineProperty(secondDropEvent, "dataTransfer", {
      value: { files: [secondDropFile] },
    });
    await fireEvent(dropZone, firstDropEvent);
    await fireEvent(dropZone, secondDropEvent);

    await waitFor(() => expect(getEditorRequests()).toHaveLength(2));
    await expect(getEditorRequests().filter(({ method, path }) => method === "POST" && path === "/api/projects")).toHaveLength(1);
    await userEvent.click(canvas.getByRole("button", { name: "지연 응답 완료" }));
    await waitFor(() => expect(canvas.getByText("첫드롭.png")).toBeVisible());
    await expect(canvas.queryByText("연속두번째드롭.png")).not.toBeInTheDocument();
    await expect(getEditorRequests().filter(({ method, path }) => method === "POST" && path === "/api/projects")).toHaveLength(1);
  },
};

export const LegacyValidTagsPreserved: Story = {
  args: { mode: "edit", scenario: "legacy-tags-preserved" },
  /** 제목만 수정했을 때 기존 유효 태그(#기호·중복 포함)를 조용히 변형하거나 삭제하지 않고 그대로 전송한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    const titleInput = await canvas.findByDisplayValue(editorProject.title);
    await userEvent.clear(titleInput);
    await userEvent.type(titleInput, "기존 태그 원문 보존 확인");
    await userEvent.click(canvas.getByRole("button", { name: "수정 저장" }));
    await expectSavedRequests([...editInitSequence, `PATCH ${base}`]);
    await expect(getEditorRequests().at(-1)?.body).toEqual({
      title: "기존 태그 원문 보존 확인",
      description: editorProject.description,
      content: editorProject.content,
      thumbnail: permanentThumbnailFixture,
      tags: ["#design", "UX", "design"],
    });
  },
};

export const InvalidExistingTagGuided: Story = {
  args: { mode: "edit", scenario: "legacy-tags-invalid" },
  /** 앞뒤 공백이 포함된 계약 위반 기존 태그는 조용히 수정하지 않고 태그 필드에서 정리를 안내한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await canvas.findByDisplayValue(editorProject.title);
    const countBeforeSave = getEditorRequests().length;
    await userEvent.click(canvas.getByRole("button", { name: "수정 저장" }));
    await expect(canvas.getByLabelText("새 태그 입력")).toHaveAttribute("aria-invalid", "true");
    await expect(canvas.getByRole("status")).toHaveTextContent("앞뒤 공백이 포함된 태그가 있습니다.");
    await expect(getEditorRequests()).toHaveLength(countBeforeSave);
    await userEvent.click(canvas.getByRole("button", { name: /planning\s+태그 삭제/ }));
    await userEvent.click(canvas.getByRole("button", { name: "수정 저장" }));
    await expectSavedRequests([...editInitSequence, `PATCH ${base}`]);
    await expect(getEditorRequests().at(-1)?.body).toMatchObject({ tags: ["UX"] });
  },
};

export const Reset: Story = {
  /** 시나리오 초기화 후 입력·파일·요청·라우터 호출이 모두 비워지는지 확인한다. */
  async play({ canvasElement }) {
    if (isEditorDocsEmbed(canvasElement)) return;
    const canvas = within(canvasElement);
    await fillEditorForPublish(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "시나리오 초기화" }));
    await expect(canvas.getByLabelText("프로젝트 제목")).toHaveValue("");
    await expect(canvas.getByLabelText("대표 이미지 주소")).toHaveValue("");
    await expect(canvas.getByRole("textbox", { name: "프로젝트 본문" })).toHaveTextContent("");
    await expect(getEditorRequests()).toHaveLength(0);
    await expect(getRouter().push).not.toHaveBeenCalled();
  },
};
