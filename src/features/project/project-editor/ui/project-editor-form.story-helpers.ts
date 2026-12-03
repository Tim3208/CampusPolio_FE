import { http, HttpResponse } from "msw";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { getRouter } from "@storybook/nextjs-vite/navigation.mock";
import {
  editorProject,
  editorProjectFiles,
  editorProjectId,
  editorUser,
  ephemeralSignedPreviewUrl,
  permanentThumbnailFixture,
  presignedThumbnailEditorProject,
  publishableContentFixture,
  unrestorableEditorProject,
  type EditorScenario,
} from "./project-editor-form.story-fixtures";

export type EditorRequest = {
  method: string;
  path: string;
  search: string;
  contentType: string | null;
  body: unknown;
  response?: unknown;
};

type Session = {
  scenario: EditorScenario;
  requests: EditorRequest[];
  release: Set<() => void>;
  disposed: boolean;
  writes: number;
  uploads: number;
  deletes: number;
  fileListReads: number;
  files: typeof editorProjectFiles[number][];
  nextFileId: number;
};

let session: Session = makeSession("success");
let snapshot = "[]";
const listeners = new Set<() => void>();

/** 요청·지연·파일 목록을 새 스토리나 명시적 reset에만 초기화한다. */
function makeSession(scenario: EditorScenario): Session {
  return {
    scenario,
    requests: [],
    release: new Set(),
    disposed: false,
    writes: 0,
    uploads: 0,
    deletes: 0,
    fileListReads: 0,
    files: editorProjectFiles.map((file) => ({ ...file })),
    nextFileId: 900,
  };
}
/** 관찰 출력에 요청 목록의 불변 snapshot을 알린다. */
function notify() { snapshot = JSON.stringify(session.requests, null, 2); listeners.forEach((listener) => listener()); }
/** 다음 스토리에 pending promise를 남기지 않고 이전 세션을 종료한다. */
export function disposeEditorSession() { session.disposed = true; session.release.forEach((release) => release()); session.release.clear(); }
/** 시나리오를 교체하고 라우터 기록도 초기화한다. */
export function resetEditorSession(scenario: EditorScenario) {
  disposeEditorSession();
  session = makeSession(scenario);
  getRouter().push.mockClear();
  notify();
}
/** 현재 스토리의 요청 관찰값을 반환한다. */
export function getEditorRequests() { return session.requests; }
/** React가 요청 변화를 구독한다. */
export function subscribeEditorRequests(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
/** 요청 변화가 있을 때만 새 문자열 snapshot을 반환한다. */
export function getEditorSnapshot() { return snapshot; }
/** 사용자가 지연 응답 완료를 눌렀을 때 이 스토리의 대기를 해제한다. */
export function releaseEditorResponses() { session.release.forEach((release) => release()); session.release.clear(); }
/** 지정된 단계만 제어 가능한 promise로 기다린다. */
async function waitForRelease(current: Session) { await new Promise<void>((resolve) => { current.release.add(resolve); }); }

/** 실제 fetch 요청의 JSON 또는 multipart file을 원래 wire 경계에서 관찰한다. */
async function recordRequest(request: Request, current: Session) {
  let body: unknown = null;
  const contentType = request.headers.get("content-type");
  if (contentType?.includes("multipart/form-data")) {
    const data = await request.formData();
    const file = data.get("file");
    const bytes = file instanceof File ? new Uint8Array(await file.arrayBuffer()) : null;
    const sha256 = bytes ? Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (byte) => byte.toString(16).padStart(2, "0")).join("") : null;
    body = {
      fields: [...data.keys()],
      file: file instanceof File
        ? {
            name: file.name,
            size: file.size,
            type: file.type,
            signature: Array.from(bytes!.slice(0, 8), (byte) => byte.toString(16).padStart(2, "0")).join(""),
            sha256,
          }
        : null,
    };
  } else if (request.method !== "GET" && request.method !== "DELETE") {
    const rawText = await request.text();
    body = rawText.trim() ? JSON.parse(rawText) : null;
  }
  const url = new URL(request.url);
  current.requests.push({ method: request.method, path: url.pathname, search: url.search, contentType, body });
  if (current === session) notify();
}

/** 백엔드 1차 계약의 success:false + code + message 오류 본문을 반환한다. */
function errorResponse(status: number, code: string, message = "로컬 시나리오 요청 실패") {
  return HttpResponse.json({ success: false, code, message }, { status });
}
/** 끝난 스토리의 응답을 성공으로 만들지 않는다. */
function disposedResponse() { return errorResponse(499, "CLIENT_CLOSED_REQUEST"); }

export const editorHandlers = [
  http.get("/api/users/me", async ({ request }) => {
    const current = session;
    await recordRequest(request, current);
    if (current.scenario === "unauthorized") {
      return errorResponse(401, "UNAUTHORIZED", "로그인이 필요합니다.");
    }
    if (current.scenario === "member-viewer") {
      return HttpResponse.json({
        success: true,
        data: { id: 909, email: "member@example.ac.kr", universityVerified: true },
      });
    }
    return HttpResponse.json({
      success: true,
      data: { ...editorUser, universityVerified: current.scenario !== "unverified" },
    });
  }),
  http.get(`/api/projects/${editorProjectId}`, async ({ request }) => {
    const current = session;
    await recordRequest(request, current);
    if (current.scenario === "load-pending") await waitForRelease(current);
    if (current.disposed) return disposedResponse();
    if (current.scenario === "load-error") return errorResponse(500, "INTERNAL_SERVER_ERROR");
    if (current.scenario === "load-not-found") return errorResponse(404, "PROJECT_NOT_FOUND", "프로젝트를 찾을 수 없습니다.");
    if (current.scenario === "ephemeral-origin") {
      return HttpResponse.json({ success: true, data: unrestorableEditorProject });
    }
    if (current.scenario === "presigned-thumbnail-origin") {
      return HttpResponse.json({ success: true, data: presignedThumbnailEditorProject });
    }
    if (current.scenario === "legacy-tags-preserved") {
      return HttpResponse.json({
        success: true,
        data: { ...editorProject, tags: ["#design", "UX", "design"] },
      });
    }
    if (current.scenario === "legacy-tags-invalid") {
      return HttpResponse.json({
        success: true,
        data: { ...editorProject, tags: [" planning ", "UX"] },
      });
    }
    if (current.scenario === "whitespace-content") {
      return HttpResponse.json({
        success: true,
        data: {
          ...editorProject,
          content: "첫 줄 두 칸 줄바꿈  \n    네 칸 들여쓰기 코드\n\n\n세 줄 개행 뒤 마지막 문단",
        },
      });
    }
    if (current.scenario === "mixed-line-endings-content") {
      return HttpResponse.json({
        success: true,
        data: {
          ...editorProject,
          content: "첫 줄 CRLF\r\n둘째 줄 LF\n셋째 줄 마지막 문단",
        },
      });
    }
    if (current.scenario === "files-unverified-opaque-ephemeral") {
      return HttpResponse.json({
        success: true,
        data: {
          ...editorProject,
          content:
            "기존 본문 ![본문 이미지](https://campuspolio-storage-2026.s3.ap-northeast-2.amazonaws.com/projects/42/content-909.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=1800&X-Amz-Signature=sig909)",
          files: [],
        },
      });
    }
    if (current.scenario === "member-viewer") {
      return HttpResponse.json({
        success: true,
        data: {
          ...editorProject,
          users: [
            { userId: 808, name: "예시 학생", role: "OWNER" },
            { userId: 909, name: "참여 학생", role: "MEMBER" },
          ],
        },
      });
    }
    return HttpResponse.json({ success: true, data: editorProject });
  }),
  http.get(`/api/projects/${editorProjectId}/files`, async ({ request }) => {
    const current = session;
    await recordRequest(request, current);
    current.fileListReads += 1;
    if (current.disposed) return disposedResponse();
    if (current.scenario === "files-load-error-retry" && current.fileListReads === 1) {
      return errorResponse(500, "INTERNAL_SERVER_ERROR", "파일 목록 서버 응답 지연");
    }
    if (current.scenario === "files-load-unauthorized") {
      return errorResponse(401, "UNAUTHORIZED", "세션이 만료되었습니다.");
    }
    if (current.scenario === "files-load-auth-required") {
      return errorResponse(401, "AUTH_REQUIRED", "로그인이 필요합니다.");
    }
    if (current.scenario === "files-load-expired-refresh" && current.fileListReads === 1) {
      return errorResponse(401, "ACCESS_TOKEN_EXPIRED", "액세스 토큰이 만료되었습니다.");
    }
    if (current.scenario === "files-load-forbidden-retry" && current.fileListReads === 1) {
      return errorResponse(403, "PROJECT_FORBIDDEN", "프로젝트 소유자만 파일 목록을 조회할 수 있습니다.");
    }
    if (current.scenario === "files-load-not-found-retry" && current.fileListReads === 1) {
      return errorResponse(404, "PROJECT_NOT_FOUND", "프로젝트를 찾을 수 없습니다.");
    }
    if (current.scenario === "files-unverified-opaque-ephemeral") {
      if (current.fileListReads === 1) {
        return errorResponse(500, "INTERNAL_SERVER_ERROR", "파일 목록 일시 조회 실패");
      }
      return HttpResponse.json({
        success: true,
        data: [
          {
            fileId: 909,
            originalName: "본문이미지.png",
            fileUrl:
              "https://campuspolio-storage-2026.s3.ap-northeast-2.amazonaws.com/projects/42/content-909.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=1800&X-Amz-Signature=sig909",
            contentType: "image/png",
            fileSize: 102400,
          },
        ],
      });
    }
    return HttpResponse.json({ success: true, data: current.files });
  }),
  http.post("/api/projects", async ({ request }) => {
    const current = session;
    await recordRequest(request, current);
    if (current.scenario === "unauthorized") {
      return errorResponse(401, "UNAUTHORIZED", "로그인이 필요합니다.");
    }
    return HttpResponse.json({ success: true, data: { projectId: editorProjectId } });
  }),
  http.patch(`/api/projects/${editorProjectId}`, async ({ request }) => {
    const current = session;
    await recordRequest(request, current);
    current.writes += 1;
    if (current.scenario === "save-pending") await waitForRelease(current);
    if (current.disposed) return disposedResponse();
    if (current.scenario === "unauthorized") return errorResponse(401, "UNAUTHORIZED", "로그인이 필요합니다.");
    if (current.scenario === "forbidden") return errorResponse(403, "PROJECT_FORBIDDEN", "프로젝트 소유자만 수정할 수 있습니다.");
    if (current.scenario === "not-found-write") return errorResponse(404, "PROJECT_NOT_FOUND", "프로젝트를 찾을 수 없습니다.");
    if (current.scenario === "edit-thumbnail-invalid") {
      return errorResponse(400, "PROJECT_THUMBNAIL_INVALID", "삭제되었거나 유효하지 않은 대표 이미지입니다.");
    }
    if (current.scenario === "save-error" || (current.scenario === "retry" && current.writes === 1)) {
      return errorResponse(500, "INTERNAL_SERVER_ERROR");
    }
    return HttpResponse.json({ success: true, data: { projectId: editorProjectId } });
  }),
  http.post(`/api/projects/${editorProjectId}/publish`, async ({ request }) => {
    const current = session;
    await recordRequest(request, current);
    current.writes += 1;
    if (current.scenario === "save-pending") await waitForRelease(current);
    if (current.disposed) return disposedResponse();
    if (current.scenario === "unauthorized") return errorResponse(401, "UNAUTHORIZED", "로그인이 필요합니다.");
    if (current.scenario === "unverified") {
      return errorResponse(403, "PROJECT_PUBLISH_FORBIDDEN", "학교 이메일 인증이 필요합니다.");
    }
    if (current.scenario === "unknown-forbidden") {
      return HttpResponse.json(
        { success: false, message: "게이트웨이 접근 정책에 의해 요청이 거부되었습니다." },
        { status: 403 },
      );
    }
    if (current.scenario === "forbidden") {
      return errorResponse(403, "PROJECT_FORBIDDEN", "프로젝트 소유자만 발행할 수 있습니다.");
    }
    if (current.scenario === "publish-content-image-invalid") {
      return errorResponse(400, "PROJECT_CONTENT_IMAGE_INVALID", "본문에 삭제된 이미지가 포함되어 있습니다.");
    }
    if (current.scenario === "save-error" || (current.scenario === "retry" && current.writes === 1)) {
      return errorResponse(500, "INTERNAL_SERVER_ERROR");
    }
    return HttpResponse.json({ success: true });
  }),
  http.post(`/api/projects/${editorProjectId}/files`, async ({ request }) => {
    const current = session;
    const data = await request.clone().formData();
    const file = data.get("file");
    await recordRequest(request, current);
    current.uploads += 1;
    if (current.scenario === "upload-pending") await waitForRelease(current);
    if (current.disposed) return disposedResponse();
    if (current.scenario === "unauthorized") return errorResponse(401, "UNAUTHORIZED", "로그인이 필요합니다.");
    if (current.scenario === "forbidden") return errorResponse(403, "PROJECT_FORBIDDEN", "프로젝트 소유자만 업로드할 수 있습니다.");
    if (
      current.scenario === "upload-error" ||
      (current.scenario === "partial-upload-error" && current.uploads === 2) ||
      (current.scenario === "retry" && current.uploads === 1)
    ) {
      return errorResponse(500, "INTERNAL_SERVER_ERROR");
    }
    const fileId = current.nextFileId;
    current.nextFileId += 1;
    const fileName = file instanceof File ? file.name : "upload.png";
    const fileUrl = `${ephemeralSignedPreviewUrl}&uploaded=${fileId}&name=${encodeURIComponent(fileName)}`;
    current.files.push({
      fileId,
      originalName: fileName,
      fileUrl,
      contentType: file instanceof File && file.type ? file.type : "image/png",
      fileSize: file instanceof File ? file.size : 0,
    });
    const response = { success: true, data: { fileId, fileUrl } };
    current.requests.at(-1)!.response = response;
    notify();
    return HttpResponse.json(response);
  }),
  http.delete(/\/api\/projects\/files\/\d+$/, async ({ request }) => {
    const current = session;
    await recordRequest(request, current);
    current.deletes += 1;
    if (current.scenario === "delete-pending") await waitForRelease(current);
    if (current.disposed) return disposedResponse();
    const fileId = Number(new URL(request.url).pathname.split("/").pop());
    if (current.scenario === "forbidden") return errorResponse(403, "PROJECT_FORBIDDEN", "프로젝트 소유자만 삭제할 수 있습니다.");
    if (current.scenario === "not-found-write") return errorResponse(404, "NOT_FOUND", "삭제할 파일을 찾을 수 없습니다.");
    if (current.scenario === "delete-stale-not-found" && current.deletes === 1) {
      current.files = current.files.filter((item) => item.fileId !== fileId);
      return errorResponse(404, "NOT_FOUND", "다른 탭에서 이미 삭제된 파일입니다.");
    }
    if (current.scenario === "delete-retry" && current.deletes === 1) {
      return errorResponse(500, "INTERNAL_SERVER_ERROR", "파일 삭제 중 일시적인 오류가 발생했습니다.");
    }
    current.files = current.files.filter((item) => item.fileId !== fileId);
    return HttpResponse.json({ success: true });
  }),
  http.post("/api/auth/refresh", async ({ request }) => {
    const current = session;
    await recordRequest(request, current);
    if (current.disposed) return disposedResponse();
    return HttpResponse.json({ success: true, data: editorUser });
  }),
];

/** 실제 제목·영구 대표 이미지·충분한 본문을 입력해 공개 발행 조건을 준비한다. */
export async function fillEditorForPublish(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  const title = await canvas.findByLabelText("프로젝트 제목");
  await userEvent.clear(title);
  await userEvent.type(title, "  새 프로젝트  ");
  const thumbnail = canvas.getByLabelText("대표 이미지 주소");
  await userEvent.clear(thumbnail);
  await userEvent.type(thumbnail, permanentThumbnailFixture);
  const editor = canvas.getByRole("textbox", { name: "프로젝트 본문" });
  await userEvent.click(editor);
  await userEvent.type(editor, publishableContentFixture);
  await expect(editor).toHaveFocus();
}

/** 라우터 이동과 엔드포인트별 method·path·query를 함께 대조한다. */
export async function expectSavedRequests(expectedCalls: string[], expectedTarget = "/mypage/projects") {
  await waitFor(() => expect(getRouter().push).toHaveBeenCalledWith(expectedTarget));
  await expect(
    getEditorRequests().map(({ method, path, search }) => `${method} ${path}${search}`),
  ).toEqual(expectedCalls);
}

/** 숨겨진 파일 input을 역할별 순서(0: 본문 이미지, 1: 대표 이미지 파일, 2: 에셋 이미지)로 찾는다. */
export function getEditorFileInput(
  canvasElement: HTMLElement,
  target: "inline" | "thumbnail" | "asset" = "asset",
) {
  const inputs = canvasElement.querySelectorAll<HTMLInputElement>('input[type="file"]');
  const index = target === "inline" ? 0 : target === "thumbnail" ? 1 : 2;
  const input = inputs[index];
  if (!input) throw new Error("제품 파일 input을 찾지 못했습니다.");
  return input;
}
