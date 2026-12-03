import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, within } from "storybook/test";
import { ProjectDetailSkeleton } from "./project-detail-skeleton";

const meta = {
  title: "Widgets/Project/ProjectDetailSkeleton",
  component: ProjectDetailSkeleton,
  parameters: {
    layout: "fullscreen",
    docs: {
      story: { inline: false },
      description: {
        component:
          "상세 조회 중의 실제 반응형 skeleton입니다. aria-busy와 안내를 제공하며 우측에 자료·AI 코드 리뷰 패널 자리를 유지합니다.",
      },
    },
  },
} satisfies Meta<typeof ProjectDetailSkeleton>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Loading: Story = {
  /** 로딩 영역의 접근성 의미와 자료·AI 코드 리뷰 2개 스켈레톤 배치를 확인한다. */
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const main = canvas.getByRole("main");
    await expect(main).toHaveAttribute("aria-busy", "true");
    await expect(canvas.getByText("프로젝트를 불러오는 중")).toBeInTheDocument();

    const sideContainer = main.querySelector(".lg\\:sticky");
    await expect(sideContainer).not.toBeNull();
    await expect(sideContainer).toHaveClass("md:grid-cols-2");
    await expect(sideContainer).toHaveClass("lg:grid-cols-1");
    await expect(sideContainer?.querySelectorAll('[data-slot="skeleton"]') ?? []).toHaveLength(2);
  },
};
