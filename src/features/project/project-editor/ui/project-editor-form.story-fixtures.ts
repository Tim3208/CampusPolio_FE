import type { ProjectDetail, ProjectFile } from "@/entities/project";
import type { UserApiResponse } from "@/entities/user";

export const editorProjectId = 4808;
export const permanentThumbnailFixture = "https://cdn.campuspolio.example/permanent/projects/4808-cover.png";
export const permanentInlineImageFixture = "/storybook/project-fixture.svg";
export const ephemeralSignedPreviewUrl = "https://s3.ap-northeast-2.amazonaws.com/campuspolio-bucket/projects/4808/preview.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=1800&X-Amz-Signature=storyfixture";
export const publishableContentFixture = "캠퍼스 구성원이 프로젝트 과정과 검증 결과를 함께 공유하고 탐색할 수 있는 아카이브 본문입니다.";

export const editorProjectFiles = [
  {
    fileId: 701,
    originalName: "기존-아키텍처.png",
    fileUrl: `${ephemeralSignedPreviewUrl}&part=701`,
    contentType: "image/png",
    fileSize: 204800,
  },
  {
    fileId: 702,
    originalName: "화면-흐름도.jpg",
    fileUrl: `${ephemeralSignedPreviewUrl}&part=702`,
    contentType: "image/jpeg",
    fileSize: 153600,
  },
] satisfies ProjectFile[];

export const editorProject = {
  projectId: editorProjectId,
  title: "캠퍼스 기록",
  description: "독립적으로 작성된 기존 요약 설명입니다.",
  content: `기존 프로젝트 본문입니다. ![기존 영구 이미지](${permanentInlineImageFixture})`,
  thumbnailUrl: permanentThumbnailFixture,
  tags: ["AI", "웹"],
  users: [{ userId: 808, name: "예시 학생", role: "OWNER" }],
  files: editorProjectFiles.map(({ fileId, originalName, fileUrl }) => ({ fileId, originalName, fileUrl })),
  viewCount: 12,
  likeCount: 3,
  isLiked: false,
  createdAt: "2026-10-26T09:00:00+09:00",
} satisfies ProjectDetail;

export const unrestorableEditorProject = {
  ...editorProject,
  content: "기존 본문에 브라우저 로컬 임시 이미지가 포함된 상태입니다. ![로컬 임시 이미지](blob:https://campuspolio.example/local-temp)",
} satisfies ProjectDetail;

export const presignedThumbnailEditorProject = {
  ...editorProject,
  content: `기존 본문에도 S3 프리사인드 이미지가 포함되어 있습니다. ![기존 본문 이미지](${ephemeralSignedPreviewUrl})`,
  thumbnailUrl: ephemeralSignedPreviewUrl,
} satisfies ProjectDetail;

export const editorUser = { id: 808, email: "storybook@example.ac.kr", universityVerified: true } satisfies UserApiResponse;

export const editorScenarios = [
  "success",
  "load-pending",
  "load-error",
  "load-not-found",
  "member-viewer",
  "ephemeral-origin",
  "presigned-thumbnail-origin",
  "files-load-error-retry",
  "files-load-unauthorized",
  "files-load-auth-required",
  "files-load-expired-refresh",
  "files-load-forbidden-retry",
  "files-load-not-found-retry",
  "files-unverified-opaque-ephemeral",
  "mixed-line-endings-content",
  "whitespace-content",
  "legacy-tags-preserved",
  "legacy-tags-invalid",
  "unknown-forbidden",
  "save-pending",
  "upload-pending",
  "unauthorized",
  "unverified",
  "forbidden",
  "not-found-write",
  "save-error",
  "publish-content-image-invalid",
  "edit-thumbnail-invalid",
  "upload-error",
  "partial-upload-error",
  "delete-pending",
  "delete-stale-not-found",
  "delete-retry",
  "retry",
] as const;

export type EditorScenario = (typeof editorScenarios)[number];
export const maxEditorFileBytes = 100 * 1024 * 1024;

export const editorPngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAGAAAABACAIAAABqVuVZAAAAhUlEQVR4nO3QQQ2AMBRAsSlBC44naA4QQRDB4b9Dkyrouu6dcp43ZY2PCBIkSFDI+IggQYIEhQgSJEiQIEGCBAmKGB8RJEiQoBBBggQJEiRIkCBBEeMjggQJEhQiSJAgQYIECRIkKGJ8RJAgQYJCBAkSJEiQIEGCBEWMjwgSJEhQiCBB/3wdlsKkdo+V5QAAAABJRU5ErkJggg==";
export const editorPngUrl = `data:image/png;base64,${editorPngBase64}`;

/** 실제 디코딩 가능한 96×64 PNG 바이트로 원래 파일 선택 UI의 입력을 만든다. */
export function createEditorPngFile(name = "본문.png") {
  return new File([Uint8Array.from(atob(editorPngBase64), (character) => character.charCodeAt(0))], name, { type: "image/png" });
}
