import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { ProjectDetailPage } from "./project-detail-page";
import { detailImage, detailProject, emptyDetailProject, failedImageProject, longDetailProject } from "./project-detail-page.story-fixtures";
import { detailReviewHandlers, detailReviewRequests, resetDetailReview } from "./project-detail-page.story-helpers";

/** 실패한 대표·본문 이미지 URL을 정상 URL로 교체하는 실제 컴포넌트 사례다. */
function ImageRecoveryExample() {
  const [recovered, setRecovered] = useState(false);
  return <><button type="button" onClick={/** 정상 URL만 교체하여 제품의 실패 상태 회복을 확인한다. */ () => setRecovered(true)}>정상 이미지로 변경</button>
    <ProjectDetailPage project={recovered ? { ...failedImageProject, thumbnailUrl: detailImage, content: "## 본문 이미지\n\n![본문 자료](" + detailImage + ")" } : failedImageProject} /></>;
}

const meta = {
  title: "Widgets/Project/ProjectDetailPage",
  component: ProjectDetailPage,
  parameters: {
    layout: "fullscreen",
    docs: { story: { inline: false, height: "700px" }, description: { component: "조회된 ProjectDetail props를 표시하는 실제 위젯입니다. Controls는 fixture만 바꿉니다. 서버 컴포넌트 조회·SSR·권한·저장은 검증하지 않습니다. AI 코드 리뷰 진입은 상세 화면에서 숨겨져 있으며 단독 리뷰 패널은 Features/Project/ProjectReviewPanel 스토리에서 검증합니다. 오류의 다시 시도는 실제 window.location.reload이므로 여기서는 실행하지 않고 별도 앱 QA에서 확인합니다. 고정 play는 자동 조작되며 Default는 수동 조작용입니다." } },
    msw: { handlers: detailReviewHandlers() },
  },
  args: { project: detailProject },
  argTypes: {
    project: { control: "object", description: "기존 공개 ProjectDetail 타입의 조회 결과 fixture. 실제 서버 요청을 실행하지 않습니다." },
    errorMessage: { control: "text", description: "조회 실패 표시. 값이 있으면 상세 대신 오류 UI를 표시합니다." },
  },
  beforeEach: resetDetailReview,
} satisfies Meta<typeof ProjectDetailPage>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Normal: Story = {
  /** 상세의 실제 자료·모음 링크와 대표 이미지, 리뷰 진입 숨김 및 리뷰 요청 0회를 확인한다. */
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("heading", { level: 1, name: detailProject.title })).toBeVisible();
    await expect(canvas.getByRole("link", { name: "프로젝트 모음으로" })).toHaveAttribute("href", "/projects");
    const file = canvas.getByRole("link", { name: detailProject.files[0].originalName });
    await expect(file).toHaveAttribute("href", detailProject.files[0].fileUrl);
    await expect(file).toHaveAttribute("target", "_blank");
    await expect(file).toHaveAttribute("rel", "noreferrer");
    await expect(canvas.getByText("가상 작성자")).toBeVisible();
    await expect(canvas.getByText("가상 참여자")).toBeVisible();
    await expect(canvas.getByRole("img", { name: detailProject.title + " 대표 이미지" })).toBeVisible();
    await expect(canvas.queryByRole("button", { name: /리뷰/ })).not.toBeInTheDocument();
    await expect(detailReviewRequests).toHaveLength(0);
  },
};
export const EmptyContent: Story = {
  args: { project: emptyDetailProject },
  /** 본문·자료·이미지·작성자·참여자가 없을 때의 실제 표시와 리뷰 진입 부재를 확인한다. */
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("heading", { name: "아직 본문이 작성되지 않았어요" })).toBeVisible();
    await expect(canvas.getByText("첨부된 자료가 없어요.")).toBeVisible();
    await expect(canvas.getByText("작성자 정보 없음")).toBeVisible();
    await expect(canvas.getByText("없음", { exact: true })).toBeVisible();
    await expect(canvas.queryByRole("img")).not.toBeInTheDocument();
    await expect(canvas.queryByRole("button", { name: /리뷰/ })).not.toBeInTheDocument();
    await expect(detailReviewRequests).toHaveLength(0);
  },
};
export const WithoutOwner: Story = { args: { project: { ...detailProject, users: [detailProject.users[1]] } } };
export const WithoutMembers: Story = { args: { project: { ...detailProject, users: [detailProject.users[0]] } } };
export const LongContent: Story = {
  args: { project: longDetailProject },
  parameters: { docs: { description: { story: "긴 제목·첨부명·표·코드. 표와 코드는 키보드 포커스 가능한 내부 스크롤 영역으로 제공하며 전체 문서 넘침을 숨기지 않습니다." } } },
  /** 실제 넘치는 표와 코드의 키보드 포커스·내부 스크롤 및 문서 폭을 확인한다. */
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const table = canvas.getByRole("region", { name: "표 영역" });
    const code = canvas.getByRole("region", { name: "코드 영역" });
    await expect(table).toHaveAttribute("tabindex", "0");
    await expect(code).toHaveAttribute("tabindex", "0");
    const backLink = canvas.getByRole("link", { name: "프로젝트 모음으로" });
    backLink.focus();
    await userEvent.tab();
    await expect(table).toHaveFocus();
    await userEvent.tab();
    await expect(code).toHaveFocus();
    code.blur();
    await expect(table.scrollWidth).toBeGreaterThan(table.clientWidth);
    await expect(code.scrollWidth).toBeGreaterThan(code.clientWidth);
    table.scrollLeft = 100;
    code.scrollLeft = 100;
    await expect(table.scrollLeft).toBeGreaterThan(0);
    await expect(code.scrollLeft).toBeGreaterThan(0);
    table.scrollLeft = 0;
    code.scrollLeft = 0;
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  },
};
export const FailedImages: Story = {
  args: { project: failedImageProject },
  /** 대표와 본문 이미지의 HTTP 실패가 각각 대체 표시로 바뀌는지 확인한다. */
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(/** 대표와 본문에서 실패 안내가 렌더될 때까지 확인한다. */ () => expect(canvas.getByText("이미지 없음")).toBeVisible());
    await expect(canvas.getByText("이미지를 불러오지 못했어요")).toBeVisible();
  },
};
export const ImageRecovery: Story = {
  render: ImageRecoveryExample,
  /** 같은 컴포넌트의 src 변경으로 실패 이미지가 회복되는지 확인한다. */
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(/** 두 이미지의 실패가 확인된 뒤 복구한다. */ () => expect(canvas.getByText("이미지 없음")).toBeVisible());
    await expect(canvas.getByText("이미지를 불러오지 못했어요")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "정상 이미지로 변경" }));
    await waitFor(/** 새 정상 이미지를 실제로 내려받았는지 확인한다. */ () => {
      const images = Array.from(canvasElement.querySelectorAll("img"));
      expect(images).toHaveLength(2);
      images.forEach(/** 각 이미지의 실제 로드 상태를 검사한다. */ (image) => expect(image.naturalWidth).toBeGreaterThan(0));
    });
    await expect(canvas.queryByText("이미지를 불러오지 못했어요")).not.toBeInTheDocument();
  },
};
export const NetworkError: Story = {
  args: {
    project: undefined,
    errorMessage: "네트워크 상태를 확인하고 잠시 후 다시 시도해 주세요.",
  },
  /** 연결 실패 시 기술 오류 대신 네트워크 안내·다시 시도·모음 링크를 확인한다. */
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("heading", { name: "프로젝트를 불러오지 못했어요" })).toBeVisible();
    await expect(canvas.getByText("네트워크 상태를 확인하고 잠시 후 다시 시도해 주세요.")).toBeVisible();
    await expect(canvas.queryByText(/fetch failed/i)).not.toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: "다시 시도" })).toBeEnabled();
    await expect(canvas.getByRole("link", { name: "프로젝트 모음으로" })).toHaveAttribute("href", "/projects");
    await expect(detailReviewRequests).toHaveLength(0);
  },
};
export const QueryError: Story = {
  args: {
    project: undefined,
    errorMessage: "일시적인 오류로 프로젝트를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.",
  },
  /** 실제 reload를 호출하지 않고 일반 조회 오류 문구·버튼·복귀 링크만 확인한다. */
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("heading", { name: "프로젝트를 불러오지 못했어요" })).toBeVisible();
    await expect(canvas.getByText("일시적인 오류로 프로젝트를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.")).toBeVisible();
    await expect(canvas.queryByText(/fetch failed/i)).not.toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: "다시 시도" })).toBeEnabled();
    await expect(canvas.getByRole("link", { name: "프로젝트 모음으로" })).toHaveAttribute("href", "/projects");
    await expect(detailReviewRequests).toHaveLength(0);
  },
};
export const MissingProject: Story = {
  args: { project: undefined },
  /** 404·없는 프로젝트 기본 안내와 회복 경로를 확인한다. */
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("heading", { name: "프로젝트를 불러오지 못했어요" })).toBeVisible();
    await expect(canvas.getByText("삭제되었거나 주소가 바뀌었을 수 있어요. 잠시 후 다시 시도해 주세요.")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "다시 시도" })).toBeEnabled();
    await expect(canvas.getByRole("link", { name: "프로젝트 모음으로" })).toHaveAttribute("href", "/projects");
  },
};
export const KeyboardAndReviewHidden: Story = {
  args: { project: { ...detailProject, projectId: 9917 } },
  /** 키보드 탐색 시 모음·본문·자료 링크만 순서대로 잡히고 자료 링크 이후 Tab에서 리뷰 정지점 없이 상세 영역을 벗어나며 임의 프로젝트 ID에서도 리뷰 POST가 0회인지 확인한다. */
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const detailMain = canvasElement.querySelector("main")!;
    const backLink = canvas.getByRole("link", { name: "프로젝트 모음으로" });
    const bodyLink = canvas.getByRole("link", { name: "프로젝트 모음" });
    const fileLink = canvas.getByRole("link", { name: detailProject.files[0].originalName });
    canvasElement.ownerDocument.body.focus();
    await userEvent.tab();
    await expect(backLink).toHaveFocus();
    await userEvent.tab();
    await expect(bodyLink).toHaveFocus();
    await userEvent.tab();
    await expect(fileLink).toHaveFocus();
    await userEvent.tab();
    await expect(fileLink).not.toHaveFocus();
    await expect(detailMain.contains(canvasElement.ownerDocument.activeElement)).toBe(false);
    await expect(canvasElement.querySelectorAll("button")).toHaveLength(0);
    await expect(detailReviewRequests).toHaveLength(0);
  },
};
