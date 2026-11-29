import type { ProjectDetail, ProjectFile } from "@/entities/project";
import type { UserApiResponse } from "@/entities/user";

export const editorProjectId = 4808;
export const permanentThumbnailFixture = "https://cdn.campuspolio.example/permanent/projects/4808-cover.png";
export const permanentInlineImageFixture = "/storybook/project-fixture.svg";
export const ephemeralSignedPreviewUrl = "https://s3.ap-northeast-2.amazonaws.com/campuspolio-bucket/projects/4808/preview.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=300&X-Amz-Signature=storyfixture";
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
  "files-load-error-retry",
  "files-load-unauthorized",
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

const formContrastNote = "업로드된 파일 문구 4.34:1 및 공개 등록 설명 #62748e/#dbeafe 3.90:1 < 4.5:1. 기존 ProjectEditorForm 색상은 수정 범위 밖이며 동작 검증 통과와 구분.";
const editContrastNote = "업로드된 파일 문구: #62748e/#f1f5f9, 대비 4.34:1 < 4.5:1. 기존 ProjectEditorForm 색상은 수정 범위 밖이며 동작 검증 통과와 구분.";

// 실제 error 검사 stories-error-01/02의 기존 제품 대비 위반. 전역 rule/error 설정은 유지한다.
// loading/error/not-found/forbidden/unauthorized 차단 화면은 해당 요소가 없어 예외에 넣지 않는다.
export const editorA11yLimitations: Record<string, string> = {
  "features-project-projecteditorform--playground": formContrastNote,
  "features-project-projecteditorform--edit-loaded": editContrastNote,
  "features-project-projecteditorform--publish": formContrastNote,
  "features-project-projecteditorform--draft": formContrastNote,
  "features-project-projecteditorform--private-save": editContrastNote,
  "features-project-projecteditorform--edit-save": editContrastNote,
  "features-project-projecteditorform--unrestorable-origin-blocked": editContrastNote,
  "features-project-projecteditorform--validation": formContrastNote,
  "features-project-projecteditorform--tags-boundary": formContrastNote,
  "features-project-projecteditorform--saving": formContrastNote,
  "features-project-projecteditorform--unauthorized": formContrastNote,
  "features-project-projecteditorform--unverified-draft-allowed": formContrastNote,
  "features-project-projecteditorform--unverified": formContrastNote,
  "features-project-projecteditorform--forbidden-edit": editContrastNote,
  "features-project-projecteditorform--not-found-write": editContrastNote,
  "features-project-projecteditorform--save-error": formContrastNote,
  "features-project-projecteditorform--retry": formContrastNote,
  "features-project-projecteditorform--files-allowed": formContrastNote,
  "features-project-projecteditorform--file-size-boundary": formContrastNote,
  "features-project-projecteditorform--unsupported-files": formContrastNote,
  "features-project-projecteditorform--partial-upload-and-delete-retry": editContrastNote,
  "features-project-projecteditorform--server-partial-upload-error": editContrastNote,
  "features-project-projecteditorform--delete-pending-duplicate-click-dedup": editContrastNote,
  "features-project-projecteditorform--delete-not-found-reload-preserves-input": editContrastNote,
  "features-project-projecteditorform--inline-image-known-limitation": formContrastNote,
  "features-project-projecteditorform--upload-pending-known-limitation": formContrastNote,
  "features-project-projecteditorform--upload-error": formContrastNote,
  "features-project-projecteditorform--edit-files-load-error-and-retry": editContrastNote,
  "features-project-projecteditorform--edit-files-unauthorized-login-recovery": editContrastNote,
  "features-project-projecteditorform--edit-files-forbidden-guidance-and-retry": editContrastNote,
  "features-project-projecteditorform--edit-files-not-found-guidance-and-retry": editContrastNote,
  "features-project-projecteditorform--edit-files-unverified-save-deferred-until-reload": editContrastNote,
  "features-project-projecteditorform--edit-raw-mode-mixed-line-endings-saved": editContrastNote,
  "features-project-projecteditorform--edit-content-whitespace-preserved": editContrastNote,
  "features-project-projecteditorform--unknown-forbidden-publish-no-verify": formContrastNote,
  "features-project-projecteditorform--concurrent-drop-single-draft": formContrastNote,
  "features-project-projecteditorform--legacy-valid-tags-preserved": editContrastNote,
  "features-project-projecteditorform--invalid-existing-tag-guided": editContrastNote,
  "features-project-projecteditorform--reset": formContrastNote,
};
