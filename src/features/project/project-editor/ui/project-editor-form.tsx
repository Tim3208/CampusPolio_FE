"use client";

import {
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  FileImage,
  Globe2,
  ImagePlus,
  Lock,
  RotateCw,
  Save,
  Tag,
  UploadCloud,
  X,
} from "lucide-react";

import {
  createProjectDraft,
  deleteProjectFile,
  findUnrestorableProjectOriginIssue,
  getProject,
  getProjectFiles,
  isProjectOwner,
  isSameProjectStorageAssetUrl,
  MAX_PROJECT_CONTENT_LENGTH,
  MAX_PROJECT_DESCRIPTION_LENGTH,
  MAX_PROJECT_TAG_COUNT,
  MAX_PROJECT_TAG_LENGTH,
  MAX_PROJECT_THUMBNAIL_LENGTH,
  MAX_PROJECT_TITLE_LENGTH,
  MIN_PROJECT_PUBLISH_CONTENT_LENGTH,
  normalizeProjectTag,
  publishProject,
  removeProjectAssetReferencesFromMarkdown,
  requestProjectFileUpload,
  updateProject,
  validateProjectUploadImageFile,
  validateProjectWritePayload,
  type ProjectDetail,
  type ProjectFile,
  type ProjectFilePurpose,
  type ProjectWriteField,
  type ProjectWriteMode,
  type ProjectWritePayload,
} from "@/entities/project";
import { getCurrentUser, type User } from "@/entities/user";
import {
  ApiError,
  registerMountedScreenOwner,
  runWithVerifiedBrowserSessionActor,
  seedBrowserAuthActor,
} from "@/shared/api";
import {
  appRoutes,
  getProjectDetailPath,
  getProjectEditPath,
  isUnauthorizedStatusOrCode,
  queryParams,
} from "@/shared/config";
import { cn } from "@/shared/lib/utils";

import { mapProjectEditorError } from "../lib/editor-error";
import {
  ProjectEditorErrorDialog,
  type ProjectEditorDialogError,
} from "./project-editor-error-dialog";
import {
  RichMarkdownEditor,
  type RichMarkdownEditorHandle,
} from "./rich-markdown-editor";

type ProjectEditorMode = "create" | "edit";

export type ProjectEditorFilesLoadError = {
  message: string;
  status?: number;
  code?: string;
};

type ProjectEditorFormProps = {
  mode: ProjectEditorMode;
  projectId?: number;
  initialProject?: ProjectDetail;
  initialFiles?: ProjectFile[];
  initialFilesError?: string | ProjectEditorFilesLoadError;
  initialUser?: User;
};

type FilesLoadState = "loading" | "loaded" | "error";

type UploadedProjectAsset = {
  fileId: number;
  name: string;
  size: number;
  contentType: string;
  previewUrl: string;
  purpose?: ProjectFilePurpose;
};

type LoadState =
  | "idle"
  | "loading"
  | "error"
  | "not-found"
  | "unauthorized"
  | "forbidden"
  | "success";

type SavingAction = "draft" | "publish" | "save" | "verify-handoff";

type FieldFeedback = {
  field: ProjectWriteField;
  message: string;
};

const recommendedTags = [
  "건축학",
  "시각디자인",
  "AI",
  "지속가능성",
  "학술연구",
  "졸업작품",
] as const;

const departments = [
  "신학과",
  "간호학과",
  "약학과",
  "자유전공학부(창의)",
  "자유전공학부(미래)",
  "경영학과",
  "글로벌한국학과",
  "영어영문학과",
  "상담심리학과",
  "유아교육과",
  "항공관광외국어학부",
  "사회복지학과",
  "음악학과",
  "아트앤디자인학과",
  "체육학과",
  "물리치료학과",
  "식품영양학과",
  "동물자원과학과",
  "바이오융합공학과",
  "화학생명과학과",
  "환경디자인원예학과",
  "인공지능융합학부",
  "컴퓨터공학부",
  "건축학과(5년제)",
  "건축학과(4년제)",
  "데이터클라우드공학과",
  "기타",
] as const;

type Department = (typeof departments)[number];

const imageAcceptValue = ".png,.jpg,.jpeg,image/png,image/jpeg";

/**
 * 파일 크기를 사용자에게 읽기 쉬운 단위로 변환한다.
 * @param size 파일 byte 크기
 * @returns 표시용 파일 크기 문자열
 */
function formatFileSize(size: number) {
  if (size <= 0) {
    return "크기 정보 없음";
  }

  if (size >= 1024 * 1024) {
    return `${(size / 1024 / 1024).toFixed(1)}MB`;
  }

  if (size >= 1024) {
    return `${Math.ceil(size / 1024)}KB`;
  }

  return `${size}B`;
}

/**
 * 마크다운 본문에서 새 초안의 기본 요약 설명 문구를 추출한다.
 * @param content 마크다운 본문
 * @returns 자동 요약 설명(최대 180자)
 */
function getMarkdownSummary(content: string) {
  const summary = content
    .replace(/!\[[^\]]*]\([^)]+\)/g, "")
    .replace(/\[([^\]]+)]\([^)]+\)/g, "$1")
    .replace(/[#>*_`~-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return summary.slice(0, 180);
}

/**
 * 편집 화면에서 사용할 연도 선택지를 만든다.
 * @returns 최근 5개 제작 연도
 */
function getProductionYears() {
  const currentYear = new Date().getFullYear();

  return Array.from({ length: 5 }, (_, index) => String(currentYear - index));
}

/**
 * 현재 편집 화면의 기본 next 경로를 만든다.
 * @param mode 등록/수정 모드
 * @param activeProjectId 현재 확보된 초안 또는 프로젝트 ID
 * @returns 로그인/인증 이후 돌아올 내부 경로
 */
function getEditorNextPath(mode: ProjectEditorMode, activeProjectId?: number) {
  if (activeProjectId) {
    return getProjectEditPath(activeProjectId);
  }

  return mode === "edit" ? appRoutes.mypageProjects : appRoutes.projectCreate;
}

/**
 * next query를 포함한 인증 관련 경로를 만든다.
 * @param route 이동할 인증 화면 경로
 * @param nextPath 인증 후 돌아올 경로
 * @returns next query가 포함된 경로
 */
function getAuthRedirectPath(route: string, nextPath: string) {
  return `${route}?${queryParams.next}=${encodeURIComponent(nextPath)}`;
}

/**
 * 서버 파일 목록 항목을 편집기 표시 모델로 변환한다.
 * @param file 서버 파일 응답 항목
 * @returns 편집기 파일 항목
 */
function mapProjectFileToAsset(file: ProjectFile): UploadedProjectAsset {
  return {
    contentType: file.contentType || "image/*",
    fileId: file.fileId,
    name: file.originalName,
    previewUrl: file.fileUrl,
    size: file.fileSize,
  };
}

/**
 * 초기 또는 런타임 파일 목록 조회 오류 입력을 상태·코드를 보존한 구조체로 정규화한다.
 * @param input 초기 전달된 문자열·구조체 또는 예외 객체
 * @returns 상태·코드·메시지가 정리된 파일 목록 오류 정보
 */
function normalizeFilesLoadError(
  input: unknown,
): ProjectEditorFilesLoadError | null {
  if (!input) {
    return null;
  }

  if (typeof input === "string") {
    const trimmed = input.trim();
    return trimmed ? { message: trimmed } : null;
  }

  if (input instanceof ApiError) {
    return {
      code: input.code ?? input.response?.code,
      message: input.message || "기존 업로드 파일 목록을 불러오지 못했습니다.",
      status: input.status,
    };
  }

  if (input instanceof Error) {
    return {
      message: input.message || "기존 업로드 파일 목록을 불러오지 못했습니다.",
    };
  }

  if (typeof input === "object" && "message" in input) {
    const record = input as Partial<ProjectEditorFilesLoadError>;
    return {
      code: typeof record.code === "string" ? record.code : undefined,
      message:
        typeof record.message === "string" && record.message.trim()
          ? record.message
          : "기존 업로드 파일 목록을 불러오지 못했습니다.",
      status: typeof record.status === "number" ? record.status : undefined,
    };
  }

  return {
    message: "기존 업로드 파일 목록을 불러오지 못했습니다.",
  };
}

/**
 * 프로젝트 등록과 수정에 공통으로 쓰이는 편집 폼을 렌더링한다.
 * @param props 등록/수정 모드, 프로젝트 ID, SSR 초기 데이터
 * @returns 프로젝트 편집 폼 UI
 */
export function ProjectEditorForm({
  initialFiles,
  initialFilesError,
  initialProject,
  initialUser,
  mode,
  projectId,
}: ProjectEditorFormProps) {
  const router = useRouter();
  seedBrowserAuthActor(initialUser?.id);
  useEffect(() => {
    if (typeof initialUser?.id !== "number") {
      return;
    }
    return registerMountedScreenOwner(initialUser.id);
  }, [initialUser?.id]);
  const richEditorRef = useRef<RichMarkdownEditorHandle | null>(null);
  const assetInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const thumbnailInputRef = useRef<HTMLInputElement | null>(null);

  const hasInitialOwnerMatch = Boolean(
    mode === "edit" &&
      initialProject &&
      initialUser &&
      isProjectOwner(initialProject, initialUser.id),
  );
  const hasInitialOwnerMismatch = Boolean(
    mode === "edit" &&
      initialProject &&
      initialUser &&
      !isProjectOwner(initialProject, initialUser.id),
  );

  const initialActiveProjectId = initialProject?.projectId ?? projectId;
  const draftProjectIdRef = useRef<number | undefined>(initialActiveProjectId);
  const draftCreationPromiseRef = useRef<Promise<number> | null>(null);
  const busyActionRef = useRef(false);
  const [draftProjectId, setDraftProjectId] = useState<number | undefined>(
    initialActiveProjectId,
  );
  const [reloadNonce, setReloadNonce] = useState(0);
  const [loadState, setLoadState] = useState<LoadState>(() => {
    if (mode !== "edit") {
      return "success";
    }

    if (hasInitialOwnerMismatch) {
      return "forbidden";
    }

    if (hasInitialOwnerMatch) {
      return "success";
    }

    return "loading";
  });
  const normalizedInitialFilesError = hasInitialOwnerMatch
    ? normalizeFilesLoadError(initialFilesError)
    : null;
  const initialFilesLoadState: FilesLoadState =
    mode !== "edit"
      ? "loaded"
      : hasInitialOwnerMatch && initialFiles !== undefined
        ? "loaded"
        : normalizedInitialFilesError
          ? "error"
          : "loading";
  const filesLoadStateRef = useRef<FilesLoadState>(initialFilesLoadState);
  const filesRequestSeqRef = useRef(0);
  const filesMutationSeqRef = useRef(0);
  const deletedFileIdsRef = useRef<Set<number>>(new Set());
  const [filesLoadState, setFilesLoadState] = useState<FilesLoadState>(
    initialFilesLoadState,
  );
  const [filesError, setFilesError] =
    useState<ProjectEditorFilesLoadError | null>(normalizedInitialFilesError);
  const [errorMessage, setErrorMessage] = useState("");
  const [title, setTitle] = useState(() =>
    hasInitialOwnerMatch && initialProject ? initialProject.title : "",
  );
  const [description, setDescription] = useState(() =>
    hasInitialOwnerMatch && initialProject
      ? (initialProject.description ?? "")
      : "",
  );
  const [hasCustomDescription, setHasCustomDescription] = useState(
    () => mode === "edit",
  );
  const [content, setContent] = useState(() =>
    hasInitialOwnerMatch && initialProject
      ? (initialProject.content ?? "")
      : "",
  );
  const [thumbnail, setThumbnail] = useState(() =>
    hasInitialOwnerMatch && initialProject
      ? (initialProject.thumbnailUrl ?? "")
      : "",
  );
  const [originalThumbnail, setOriginalThumbnail] = useState(() =>
    hasInitialOwnerMatch && initialProject
      ? (initialProject.thumbnailUrl ?? "")
      : "",
  );
  const [tags, setTags] = useState<string[]>(() =>
    hasInitialOwnerMatch && initialProject && Array.isArray(initialProject.tags)
      ? [...initialProject.tags]
      : [],
  );
  const [tagInput, setTagInput] = useState("");
  const [productionYear, setProductionYear] = useState(
    String(new Date().getFullYear()),
  );
  const [term, setTerm] = useState("1");
  const [department, setDepartment] = useState<Department>(departments[0]);
  const [isPublic, setIsPublic] = useState(true);
  const [uploadedAssets, setUploadedAssets] = useState<UploadedProjectAsset[]>(
    () =>
      hasInitialOwnerMatch && initialFiles
        ? initialFiles.map(mapProjectFileToAsset)
        : [],
  );
  const [thumbnailPreviewAsset, setThumbnailPreviewAsset] =
    useState<UploadedProjectAsset | null>(null);
  const [nonThumbnailEphemeralUrls, setNonThumbnailEphemeralUrls] = useState<
    string[]
  >([]);
  const [deletedAssetUrls, setDeletedAssetUrls] = useState<string[]>([]);
  const thumbnailEditSeqRef = useRef(0);
  const [isUploading, setIsUploading] = useState(false);
  const [pendingInlineImages, setPendingInlineImages] = useState<
    Array<{ name: string; fileUrl: string }>
  >([]);
  const [deletingFileIds, setDeletingFileIds] = useState<number[]>([]);
  const deletingFileIdSetRef = useRef<Set<number>>(new Set());
  const [savingAction, setSavingAction] = useState<SavingAction | null>(null);
  const [notice, setNotice] = useState("");
  const [fieldFeedback, setFieldFeedback] = useState<FieldFeedback | null>(
    null,
  );
  const [dialogError, setDialogError] =
    useState<ProjectEditorDialogError | null>(null);

  const years = getProductionYears();
  const isSaving = savingAction !== null;
  const isDeletingAnyFile = deletingFileIds.length > 0;
  const isInsertingInlineImage = pendingInlineImages.length > 0;
  const isFilesLoading = filesLoadState === "loading";
  const effectiveDescription = hasCustomDescription
    ? description
    : getMarkdownSummary(content);
  const knownNonThumbnailEphemeralUrlSet = useMemo(
    () => new Set(nonThumbnailEphemeralUrls.filter(Boolean)),
    [nonThumbnailEphemeralUrls],
  );
  const deletedAssetUrlSet = useMemo(
    () => new Set(deletedAssetUrls.filter(Boolean)),
    [deletedAssetUrls],
  );
  const originIssue = useMemo(
    () =>
      findUnrestorableProjectOriginIssue({
        content,
        deletedAssetUrls: deletedAssetUrlSet,
        description: effectiveDescription,
        knownNonThumbnailEphemeralUrls: knownNonThumbnailEphemeralUrlSet,
        tags,
        thumbnail,
        title,
      }),
    [
      content,
      deletedAssetUrlSet,
      effectiveDescription,
      knownNonThumbnailEphemeralUrlSet,
      tags,
      thumbnail,
      title,
    ],
  );

  /**
   * 파일 목록 조회 상태를 ref와 state에 동시에 반영한다.
   * @param nextState 전환할 파일 목록 상태
   */
  const syncFilesLoadState = useCallback((nextState: FilesLoadState) => {
    filesLoadStateRef.current = nextState;
    setFilesLoadState(nextState);
  }, []);

  /**
   * 확보된 초안 ID를 ref와 state에 동시에 반영해 연속 요청이 같은 ID를 사용하게 한다.
   * @param nextProjectId 반영할 프로젝트 ID
   */
  function syncDraftProjectId(nextProjectId: number) {
    draftProjectIdRef.current = nextProjectId;
    setDraftProjectId(nextProjectId);
  }

  /**
   * 비-대표 이미지(`CONTENT_IMAGE` 등) 업로드로 발급된 임시 URL을 별도 추적해
   * 대표 이미지 입력란에 잘못 붙여넣는 경우를 차단한다.
   * @param urls 추가할 비-대표 이미지 임시 URL 배열
   */
  const registerNonThumbnailEphemeralUrls = useCallback((urls: string[]) => {
    const valid = urls.map((url) => url.trim()).filter(Boolean);

    if (valid.length === 0) {
      return;
    }

    setNonThumbnailEphemeralUrls((current) => {
      const merged = new Set(current);

      for (const item of valid) {
        merged.add(item);
      }

      return Array.from(merged);
    });
  }, []);

  /**
   * 서버 파일 목록을 조회하고 그사이 발생한 로컬 업로드·삭제 변경을 덮어쓰지 않도록 순서에 맞춰 병합한다.
   * @param targetProjectId 조회할 프로젝트 ID
   * @param isCancelled 언마운트 여부 확인 콜백
   */
  const loadProjectFileList = useCallback(
    async (targetProjectId: number, isCancelled?: () => boolean) => {
      const requestSeq = ++filesRequestSeqRef.current;
      const mutationAtStart = filesMutationSeqRef.current;
      syncFilesLoadState("loading");
      setFilesError(null);

      try {
        const files = await getProjectFiles(targetProjectId);

        if (isCancelled?.() || requestSeq !== filesRequestSeqRef.current) {
          return;
        }

        const mappedServerAssets = files
          .filter((item) => !deletedFileIdsRef.current.has(item.fileId))
          .map(mapProjectFileToAsset);

        setUploadedAssets((currentAssets) => {
          if (mutationAtStart === filesMutationSeqRef.current) {
            return mappedServerAssets;
          }

          const serverIds = new Set(
            mappedServerAssets.map((item) => item.fileId),
          );
          const localOnlyAssets = currentAssets.filter(
            (item) =>
              !serverIds.has(item.fileId) &&
              !deletedFileIdsRef.current.has(item.fileId),
          );

          return [...mappedServerAssets, ...localOnlyAssets];
        });
        setThumbnailPreviewAsset((currentPreview) => {
          if (!currentPreview) {
            return null;
          }
          if (deletedFileIdsRef.current.has(currentPreview.fileId)) {
            return null;
          }
          if (
            mutationAtStart === filesMutationSeqRef.current &&
            !mappedServerAssets.some(
              (item) => item.fileId === currentPreview.fileId,
            )
          ) {
            return null;
          }
          return currentPreview;
        });
        syncFilesLoadState("loaded");
      } catch (fileError) {
        if (isCancelled?.() || requestSeq !== filesRequestSeqRef.current) {
          return;
        }

        setFilesError(normalizeFilesLoadError(fileError));
        syncFilesLoadState("error");
      }
    },
    [syncFilesLoadState],
  );

  /**
   * 파일 목록 조회 실패 시 사용자가 명시적으로 파일 목록만 다시 불러온다.
   */
  async function handleRetryLoadFiles() {
    const targetId = draftProjectIdRef.current ?? projectId;

    if (!targetId || busyActionRef.current || filesLoadStateRef.current === "loading") {
      return;
    }

    await loadProjectFileList(targetId);
  }

  useLayoutEffect(() => {
    if (
      isUploading ||
      isSaving ||
      isFilesLoading ||
      isDeletingAnyFile ||
      pendingInlineImages.length === 0 ||
      !richEditorRef.current
    ) {
      return;
    }

    // disabled=false가 contenteditable/textarea DOM에 반영된 commit 이후 본문 이미지를 삽입한다.
    let failedCount = 0;

    for (const item of pendingInlineImages) {
      const inserted = richEditorRef.current.insertImage(
        item.name,
        item.fileUrl,
      );

      if (!inserted) {
        failedCount += 1;
      }
    }

    setPendingInlineImages([]);

    if (failedCount === 0) {
      setNotice("이미지를 업로드하여 본문에 삽입했습니다.");
    } else if (failedCount === pendingInlineImages.length) {
      setNotice(
        "이미지를 업로드했지만 본문 자동 삽입에 실패했습니다. 첨부 파일 목록 또는 Markdown 원문 편집에서 확인해주세요.",
      );
    } else {
      setNotice(
        `일부 이미지(${failedCount}개)의 본문 자동 삽입에 실패했습니다. 첨부 파일 목록 또는 Markdown 원문 편집에서 확인해주세요.`,
      );
    }
  }, [
    isDeletingAnyFile,
    isFilesLoading,
    isSaving,
    isUploading,
    pendingInlineImages,
  ]);

  useEffect(() => {
    if (mode !== "edit" || !projectId) {
      return;
    }

    let ignore = false;
    const targetProjectId = projectId;

    if (hasInitialOwnerMismatch) {
      return;
    }

    if (
      hasInitialOwnerMatch &&
      (initialFiles !== undefined || Boolean(initialFilesError)) &&
      reloadNonce === 0
    ) {
      return;
    }

    /**
     * 수정 대상의 본인 OWNER 권한과 프로젝트 상세·파일 목록을 불러온다.
     */
    async function loadEditableProject() {
      if (!hasInitialOwnerMatch || reloadNonce > 0) {
        setLoadState("loading");
      }

      setErrorMessage("");

      try {
        let verifiedOwnerProject =
          hasInitialOwnerMatch && reloadNonce === 0 ? initialProject : undefined;

        if (!verifiedOwnerProject) {
          let currentUser: User;

          try {
            currentUser = await getCurrentUser({ cache: "no-store" });
          } catch (userError) {
            if (ignore) {
              return;
            }

            if (userError instanceof ApiError && userError.status === 401) {
              setErrorMessage("프로젝트를 수정하려면 먼저 로그인해야 합니다.");
              setLoadState("unauthorized");
              return;
            }

            setErrorMessage(
              userError instanceof Error
                ? userError.message
                : "로그인 상태를 확인하지 못했습니다.",
            );
            setLoadState("error");
            return;
          }

          let loadedProject: ProjectDetail;

          try {
            loadedProject = await getProject(targetProjectId);
          } catch (projectError) {
            if (ignore) {
              return;
            }

            if (
              projectError instanceof ApiError &&
              projectError.status === 404
            ) {
              setErrorMessage("요청한 프로젝트를 찾을 수 없습니다.");
              setLoadState("not-found");
              return;
            }

            if (
              projectError instanceof ApiError &&
              projectError.status === 401
            ) {
              setErrorMessage("프로젝트를 수정하려면 먼저 로그인해야 합니다.");
              setLoadState("unauthorized");
              return;
            }

            setErrorMessage(
              projectError instanceof Error
                ? projectError.message
                : "프로젝트 정보를 불러오지 못했습니다.",
            );
            setLoadState("error");
            return;
          }

          if (!isProjectOwner(loadedProject, currentUser.id)) {
            if (!ignore) {
              setLoadState("forbidden");
            }
            return;
          }

          verifiedOwnerProject = loadedProject;

          if (!ignore) {
            syncDraftProjectId(loadedProject.projectId);
            setTitle(loadedProject.title);
            setDescription(loadedProject.description ?? "");
            setHasCustomDescription(true);
            setContent(loadedProject.content ?? "");
            setThumbnail(loadedProject.thumbnailUrl ?? "");
            setOriginalThumbnail(loadedProject.thumbnailUrl ?? "");
            setTags(
              Array.isArray(loadedProject.tags) ? [...loadedProject.tags] : [],
            );
          }
        }

        await loadProjectFileList(targetProjectId, () => ignore);

        if (!ignore) {
          setLoadState("success");
        }
      } catch (error) {
        if (ignore) {
          return;
        }

        setErrorMessage(
          error instanceof Error
            ? error.message
            : "프로젝트 정보를 불러오지 못했습니다.",
        );
        setLoadState("error");
      }
    }

    void loadEditableProject();

    return () => {
      ignore = true;
    };
  }, [
    hasInitialOwnerMatch,
    hasInitialOwnerMismatch,
    initialFiles,
    initialFilesError,
    initialProject,
    loadProjectFileList,
    mode,
    projectId,
    reloadNonce,
  ]);

  /**
   * SSR 초기 소유자(`initialUser.id`)가 전달된 편집 화면에서 소유자 확인과 쓰기 요청 전체를 단일 공유 잠금 안에서 실행한다.
   * 사용자 확인 직후 첫 쓰기 사이에 다른 탭의 로그인이 끼어들어 타 계정 소유로 저장되는 경합을 차단한다.
   * @param action 잠금 내부에서 실행할 쓰기 작업
   * @returns 작업 결과
   */
  function withEditorOwnerSession<T>(action: () => Promise<T>): Promise<T> {
    return runWithVerifiedBrowserSessionActor(initialUser?.id, action);
  }

  /**
   * 임시 프로젝트가 없으면 생성하고 진행 중인 생성 Promise를 공유해 중복 초안 생성을 막는다.
   * @returns 저장과 파일 업로드에 사용할 단일 프로젝트 ID
   */
  async function ensureDraftProjectId() {
    if (draftProjectIdRef.current) {
      return draftProjectIdRef.current;
    }

    if (draftCreationPromiseRef.current) {
      return draftCreationPromiseRef.current;
    }

    const safeDraftDescription = effectiveDescription.slice(
      0,
      MAX_PROJECT_DESCRIPTION_LENGTH,
    );
    const trimmedTitle = title.trim();
    const safeDraftTitle =
      trimmedTitle.slice(0, MAX_PROJECT_TITLE_LENGTH) || "새 프로젝트";

    const creationPromise = (async () => {
      const draft = await createProjectDraft({
        description: safeDraftDescription,
        title: safeDraftTitle,
      });
      syncDraftProjectId(draft.projectId);
      return draft.projectId;
    })();

    draftCreationPromiseRef.current = creationPromise;

    try {
      return await creationPromise;
    } finally {
      if (draftCreationPromiseRef.current === creationPromise) {
        draftCreationPromiseRef.current = null;
      }
    }
  }

  /**
   * 현재 폼 입력 상태에서 다섯 필드 쓰기 원본 객체를 구성한다.
   * @returns 검증 전 다섯 필드 객체
   */
  function getRawWritePayload(): ProjectWritePayload {
    return {
      content,
      description: hasCustomDescription
        ? description
        : getMarkdownSummary(content),
      tags,
      thumbnail,
      title,
    };
  }

  const writeValidationOptions = useMemo(
    () => ({
      deletedAssetUrls: deletedAssetUrlSet,
      knownNonThumbnailEphemeralUrls: knownNonThumbnailEphemeralUrlSet,
      preservedOriginalThumbnail:
        mode === "edit" ? originalThumbnail : undefined,
    }),
    [
      deletedAssetUrlSet,
      knownNonThumbnailEphemeralUrlSet,
      mode,
      originalThumbnail,
    ],
  );

  /**
   * 요청 직전 다섯 필드를 검사하고 실패 시 필드 안내 문구를 표시한다.
   * @param writeMode 저장(`update`) 또는 발행(`publish`)
   * @returns 검증을 통과한 다섯 필드 payload. 실패 시 null
   */
  function validateCurrentFormPayload(
    writeMode: ProjectWriteMode,
  ): ProjectWritePayload | null {
    const validation = validateProjectWritePayload(
      getRawWritePayload(),
      writeMode,
      writeValidationOptions,
    );

    if (!validation.ok) {
      setFieldFeedback({
        field: validation.field,
        message: validation.message,
      });
      setNotice(validation.message);
      return null;
    }

    setFieldFeedback(null);
    return validation.payload;
  }

  /**
   * 태그 목록에 새 태그를 길이·중복·개수 검사를 거쳐 추가한다.
   * @param value 추가할 태그 입력값
   */
  function addTag(value: string) {
    const tag = normalizeProjectTag(value);

    if (!tag) {
      return;
    }

    if (tag.length > MAX_PROJECT_TAG_LENGTH) {
      setFieldFeedback({
        field: "tags",
        message: `태그는 각 ${MAX_PROJECT_TAG_LENGTH}자 이하로 입력해주세요.`,
      });
      setNotice(`태그는 각 ${MAX_PROJECT_TAG_LENGTH}자 이하로 입력해주세요.`);
      return;
    }

    if (
      tags.some(
        (existing) =>
          existing === tag || normalizeProjectTag(existing) === tag,
      )
    ) {
      setTagInput("");
      return;
    }

    if (tags.length >= MAX_PROJECT_TAG_COUNT) {
      setFieldFeedback({
        field: "tags",
        message: `태그는 최대 ${MAX_PROJECT_TAG_COUNT}개까지 추가할 수 있습니다.`,
      });
      setNotice(`태그는 최대 ${MAX_PROJECT_TAG_COUNT}개까지 추가할 수 있습니다.`);
      return;
    }

    setFieldFeedback((current) =>
      current?.field === "tags" ? null : current,
    );
    setNotice("");
    setTags((currentTags) => [...currentTags, tag]);
    setTagInput("");
  }

  /**
   * 선택한 태그를 목록에서 제거한다.
   * @param targetIndex 제거할 태그 위치
   */
  function removeTagAt(targetIndex: number) {
    setTags((currentTags) =>
      currentTags.filter((_, index) => index !== targetIndex),
    );
    setFieldFeedback((current) =>
      current?.field === "tags" ? null : current,
    );
  }

  /**
   * 태그 입력 Enter 키로 태그를 추가한다.
   * @param event 태그 입력 키보드 이벤트
   */
  function handleTagKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter") {
      return;
    }

    event.preventDefault();
    addTag(tagInput);
  }

  /**
   * 목적별 이미지 파일 목록을 사전검사 후 같은 초안 ID로 순차 업로드하고 개별 성공을 즉시 반영한다.
   * @param files 선택 또는 드롭된 파일 목록
   * @param purpose 업로드 목적 query 값
   * @param sourceLabel 안내 문구용 동작 구분
   */
  async function uploadFilesWithPurpose(
    files: FileList | File[],
    purpose: ProjectFilePurpose,
    sourceLabel: "asset" | "inline" | "thumbnail",
  ) {
    const nextFiles = Array.from(files);

    if (
      nextFiles.length === 0 ||
      busyActionRef.current ||
      deletingFileIdSetRef.current.size > 0 ||
      filesLoadStateRef.current === "loading"
    ) {
      return;
    }

    const thumbnailEditSeqAtStart = thumbnailEditSeqRef.current;
    busyActionRef.current = true;
    setIsUploading(true);
    setNotice("");

    let uploadedCount = 0;

    try {
      const firstFileIssue = validateProjectUploadImageFile(nextFiles[0]);
      if (firstFileIssue) {
        setNotice(firstFileIssue.message);
        return;
      }

      let stoppedByPreflight = false;
      await withEditorOwnerSession(async () => {
        for (const file of nextFiles) {
          const preflightIssue = validateProjectUploadImageFile(file);

          if (preflightIssue) {
            const prefix =
              uploadedCount > 0
                ? `앞선 ${uploadedCount}개 파일은 목록에 반영되었습니다. `
                : "";
            setNotice(`${prefix}${preflightIssue.message}`);
            stoppedByPreflight = true;
            return;
          }

          const targetProjectId = await ensureDraftProjectId();
          const upload = await requestProjectFileUpload(
            targetProjectId,
            file,
            purpose,
          );
          const asset: UploadedProjectAsset = {
            contentType: file.type || "image/*",
            fileId: upload.fileId,
            name: file.name,
            previewUrl: upload.fileUrl,
            purpose,
            size: file.size,
          };

          filesMutationSeqRef.current += 1;
          deletedFileIdsRef.current.delete(upload.fileId);
          setDeletedAssetUrls((current) =>
            current.filter(
              (url) => !isSameProjectStorageAssetUrl(url, upload.fileUrl),
            ),
          );
          setUploadedAssets((currentAssets) => [...currentAssets, asset]);

          if (purpose === "THUMBNAIL") {
            setThumbnailPreviewAsset(asset);
            // 업로드 대기 중 사용자가 대표 이미지 주소를 직접 수정하지 않은 경우에만 자동 반영한다.
            if (thumbnailEditSeqRef.current === thumbnailEditSeqAtStart) {
              setThumbnail(upload.fileUrl);
              setFieldFeedback((current) =>
                current?.field === "thumbnail" ? null : current,
              );
            }
          } else {
            registerNonThumbnailEphemeralUrls([upload.fileUrl]);
            if (sourceLabel === "inline") {
              setPendingInlineImages((current) => [
                ...current,
                { name: file.name, fileUrl: upload.fileUrl },
              ]);
            }
          }

          uploadedCount += 1;
        }
      });

      if (stoppedByPreflight) {
        return;
      }

      if (sourceLabel === "thumbnail") {
        setNotice(
          "대표 이미지 파일을 업로드하여 대표 이미지 주소에 반영했습니다. 조회 시 서버에서 30분마다 유효 주소로 갱신됩니다.",
        );
      } else if (sourceLabel === "inline") {
        setNotice("이미지를 업로드했습니다. 본문에 삽입하는 중입니다...");
      } else {
        setNotice(`${uploadedCount}개 이미지 파일을 업로드했습니다.`);
      }
    } catch (error) {
      const mapped = mapProjectEditorError(error, "upload");
      setDialogError(mapped.dialog);

      if (uploadedCount > 0) {
        setNotice(
          `앞선 ${uploadedCount}개 파일은 업로드되어 목록에 유지됩니다.`,
        );
      }
    } finally {
      busyActionRef.current = false;
      setIsUploading(false);
    }
  }

  /**
   * 첨부 이미지 input 변경을 처리한다.
   * @param event 파일 input 변경 이벤트
   */
  function handleAssetInputChange(event: ChangeEvent<HTMLInputElement>) {
    const selectedFiles = event.target.files
      ? Array.from(event.target.files)
      : [];
    event.target.value = "";

    if (selectedFiles.length > 0) {
      void uploadFilesWithPurpose(selectedFiles, "CONTENT_IMAGE", "asset");
    }
  }

  /**
   * 본문 이미지 업로드 버튼의 input 변경을 처리한다.
   * @param event 파일 input 변경 이벤트
   */
  function handleInlineImageChange(event: ChangeEvent<HTMLInputElement>) {
    const selectedFiles = event.target.files
      ? Array.from(event.target.files)
      : [];
    event.target.value = "";

    if (selectedFiles.length > 0) {
      void uploadFilesWithPurpose(selectedFiles, "CONTENT_IMAGE", "inline");
    }
  }

  /**
   * 대표 이미지 전용 파일 업로드 input 변경을 처리한다.
   * @param event 파일 input 변경 이벤트
   */
  function handleThumbnailFileChange(event: ChangeEvent<HTMLInputElement>) {
    const selectedFiles = event.target.files
      ? Array.from(event.target.files)
      : [];
    event.target.value = "";

    if (selectedFiles.length > 0) {
      void uploadFilesWithPurpose(selectedFiles, "THUMBNAIL", "thumbnail");
    }
  }

  /**
   * 파일 드래그 오버 기본 동작을 막는다.
   * @param event 드래그 이벤트
   */
  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
  }

  /**
   * 드롭된 이미지 파일을 업로드하며 진행 중인 업로드·저장·파일 목록 조회 중에는 중복 진입을 차단한다.
   * @param event 드롭 이벤트
   */
  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();

    if (
      busyActionRef.current ||
      isUploading ||
      isSaving ||
      isDeletingAnyFile ||
      deletingFileIdSetRef.current.size > 0 ||
      filesLoadStateRef.current === "loading"
    ) {
      return;
    }

    void uploadFilesWithPurpose(
      event.dataTransfer.files,
      "CONTENT_IMAGE",
      "asset",
    );
  }

  /**
   * 서버에 파일 삭제(`DELETE /api/projects/files/{fileId}`)를 요청하고 성공 시에만 목록에서 제거한다.
   * @param asset 삭제할 파일 항목
   */
  async function handleDeleteAsset(asset: UploadedProjectAsset) {
    if (
      busyActionRef.current ||
      filesLoadStateRef.current === "loading" ||
      deletingFileIdSetRef.current.has(asset.fileId)
    ) {
      return;
    }

    deletingFileIdSetRef.current.add(asset.fileId);
    setDeletingFileIds((current) => [...current, asset.fileId]);
    setNotice("");

    try {
      await withEditorOwnerSession(() => deleteProjectFile(asset.fileId));
      filesMutationSeqRef.current += 1;
      deletedFileIdsRef.current.add(asset.fileId);
      setUploadedAssets((currentAssets) =>
        currentAssets.filter((item) => item.fileId !== asset.fileId),
      );
      setThumbnailPreviewAsset((currentPreview) =>
        currentPreview?.fileId === asset.fileId ? null : currentPreview,
      );
      if (asset.previewUrl) {
        setDeletedAssetUrls((current) =>
          current.includes(asset.previewUrl)
            ? current
            : [...current, asset.previewUrl],
        );
        setPendingInlineImages((current) =>
          current.filter(
            (item) =>
              !isSameProjectStorageAssetUrl(item.fileUrl, asset.previewUrl),
          ),
        );
        setThumbnail((currentThumbnail) =>
          isSameProjectStorageAssetUrl(currentThumbnail, asset.previewUrl)
            ? ""
            : currentThumbnail,
        );
        setContent((currentContent) =>
          removeProjectAssetReferencesFromMarkdown(
            currentContent,
            asset.previewUrl,
          ),
        );
      }
      setNotice(`${asset.name} 파일을 삭제했습니다.`);
    } catch (error) {
      const mapped = mapProjectEditorError(error, "delete");
      setDialogError(mapped.dialog);
    } finally {
      deletingFileIdSetRef.current.delete(asset.fileId);
      setDeletingFileIds((current) =>
        current.filter((id) => id !== asset.fileId),
      );
    }
  }

  /**
   * API 예외를 맥락별 오류 대화상자와 필드 위치 안내로 반영한다.
   * @param error 발생한 예외
   * @param context 동작 맥락(`save` | `publish`)
   */
  function handleWriteFailure(error: unknown, context: "save" | "publish") {
    const mapped = mapProjectEditorError(error, context);

    if (mapped.field) {
      setFieldFeedback({
        field: mapped.field,
        message: mapped.dialog.description,
      });
    }

    setDialogError(mapped.dialog);
  }

  /**
   * 파일 목록 조회가 진행 중이거나 실패해 첨부 파일·삭제·대표 이미지 상태를 확인할 수 없을 때는
   * 사용자 입력을 그대로 유지한 채 전체 저장·발행 전송을 보류한다.
   * @returns 저장 안전성이 확인되면 true, 보류가 필요하면 false
   */
  function ensureFilesSafetyVerifiedBeforeWrite(): boolean {
    if (filesLoadStateRef.current === "loading") {
      const message =
        "첨부 파일 목록 확인이 완료된 뒤 저장할 수 있습니다.";
      setNotice(message);
      setDialogError({
        action: "close",
        actionLabel: "확인",
        description: message,
        title: "파일 목록 확인 중입니다",
      });
      return false;
    }

    if (filesLoadStateRef.current === "error") {
      const message =
        "첨부 파일 목록을 확인하지 못한 상태에서는 전체 저장을 보류합니다. 에셋 영역에서 파일 목록을 다시 불러온 뒤 저장해주세요.";
      setNotice(message);
      setDialogError({
        action: "close",
        actionLabel: "확인",
        description: message,
        title: "파일 목록을 먼저 확인해주세요",
      });
      return false;
    }

    return true;
  }

  /**
   * 현재 다섯 필드를 검증한 뒤 초안 또는 기존 프로젝트를 PATCH로 전체 저장한다.
   * @param actionLabel 진행 중인 저장 동작 구분
   */
  async function executeFullSave(actionLabel: "draft" | "save") {
    if (
      busyActionRef.current ||
      isSaving ||
      isUploading ||
      isInsertingInlineImage ||
      deletingFileIdSetRef.current.size > 0
    ) {
      return;
    }

    if (!ensureFilesSafetyVerifiedBeforeWrite()) {
      return;
    }

    const payload = validateCurrentFormPayload("update");

    if (!payload) {
      return;
    }

    busyActionRef.current = true;
    setSavingAction(actionLabel);
    setNotice("");

    try {
      await withEditorOwnerSession(async () => {
        const targetProjectId = await ensureDraftProjectId();
        await updateProject(targetProjectId, payload, writeValidationOptions);
      });
      router.push(appRoutes.mypageProjects);
    } catch (error) {
      handleWriteFailure(error, "save");
    } finally {
      busyActionRef.current = false;
      setSavingAction(null);
    }
  }

  /**
   * Draft 상태로 현재 프로젝트를 임시 저장한다.
   */
  async function handleDraftSave() {
    await executeFullSave("draft");
  }

  /**
   * 폼 제출 시 모드와 공개 설정에 따라 전체 PATCH 또는 단일 전체 publish를 실행한다.
   * @param event 폼 제출 이벤트
   */
  async function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (
      busyActionRef.current ||
      isSaving ||
      isUploading ||
      isInsertingInlineImage ||
      deletingFileIdSetRef.current.size > 0
    ) {
      return;
    }

    if (mode === "edit") {
      await executeFullSave("save");
      return;
    }

    if (!isPublic) {
      await executeFullSave("draft");
      return;
    }

    if (!ensureFilesSafetyVerifiedBeforeWrite()) {
      return;
    }

    const payload = validateCurrentFormPayload("publish");

    if (!payload) {
      return;
    }

    busyActionRef.current = true;
    setSavingAction("publish");
    setNotice("");

    try {
      await withEditorOwnerSession(async () => {
        const targetProjectId = await ensureDraftProjectId();
        await publishProject(targetProjectId, payload, writeValidationOptions);
      });
      router.push(appRoutes.mypageProjects);
    } catch (error) {
      handleWriteFailure(error, "publish");
    } finally {
      busyActionRef.current = false;
      setSavingAction(null);
    }
  }

  /**
   * 현재 확보된 초안 ID를 유지한 복귀 경로로 로그인 화면에 이동한다.
   */
  function goToLogin() {
    const activeId = draftProjectIdRef.current ?? projectId;
    const nextPath = getEditorNextPath(mode, activeId);
    setDialogError(null);
    router.push(getAuthRedirectPath(appRoutes.login, nextPath));
  }

  /**
   * 학교 이메일 인증 이동 전에 저장 가능한 초안을 같은 ID에 저장한 뒤 복귀 경로와 함께 이동한다.
   */
  async function goToVerifyEmail() {
    if (busyActionRef.current) {
      return;
    }

    setDialogError(null);

    let activeId = draftProjectIdRef.current ?? projectId;

    if (
      mode === "create" &&
      filesLoadStateRef.current !== "loading" &&
      filesLoadStateRef.current !== "error"
    ) {
      const draftValidation = validateProjectWritePayload(
        getRawWritePayload(),
        "update",
        writeValidationOptions,
      );

      if (draftValidation.ok) {
        busyActionRef.current = true;
        setSavingAction("verify-handoff");

        try {
          await withEditorOwnerSession(async () => {
            const ensuredId = await ensureDraftProjectId();
            await updateProject(
              ensuredId,
              draftValidation.payload,
              writeValidationOptions,
            );
            activeId = ensuredId;
          });
        } catch (error) {
          busyActionRef.current = false;
          setSavingAction(null);
          handleWriteFailure(error, "save");
          return;
        }

        busyActionRef.current = false;
        setSavingAction(null);
      }
    }

    const nextPath = getEditorNextPath(mode, activeId);
    router.push(getAuthRedirectPath(appRoutes.verifyEmail, nextPath));
  }

  const effectiveLoadState: LoadState = hasInitialOwnerMismatch
    ? "forbidden"
    : loadState;

  if (effectiveLoadState === "loading") {
    return (
      <div className="rounded-lg border border-slate-200 bg-white p-10 text-sm text-slate-700">
        프로젝트 정보를 불러오는 중입니다.
      </div>
    );
  }

  if (effectiveLoadState === "unauthorized") {
    return (
      <div
        role="alert"
        className="rounded-lg border border-slate-200 bg-white p-10"
      >
        <p className="text-lg font-bold text-slate-950">로그인이 필요합니다</p>
        <p className="mt-2 text-sm text-slate-700">
          {errorMessage || "프로젝트를 수정하려면 먼저 로그인해야 합니다."}
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <button
            type="button"
            onClick={goToLogin}
            className="inline-flex h-10 items-center rounded-md bg-main-10 px-4 text-sm font-bold text-white transition hover:bg-main-11"
          >
            로그인하기
          </button>
          <button
            type="button"
            onClick={() => router.push(appRoutes.mypageProjects)}
            className="inline-flex h-10 items-center gap-2 rounded-md bg-slate-200 px-4 text-sm font-bold text-slate-800"
          >
            프로젝트 모음으로 돌아가기
          </button>
        </div>
      </div>
    );
  }

  if (effectiveLoadState === "forbidden") {
    return (
      <div
        role="alert"
        className="rounded-lg border border-slate-200 bg-white p-10"
      >
        <p className="text-lg font-bold text-slate-950">
          프로젝트 소유자만 수정할 수 있습니다
        </p>
        <p className="mt-2 text-sm text-slate-700">
          이 프로젝트의 열람 권한이 있더라도 내용 저장·발행·파일 관리는 소유자(OWNER)만 수행할 수 있습니다.
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          {projectId ? (
            <button
              type="button"
              onClick={() => router.push(getProjectDetailPath(projectId))}
              className="inline-flex h-10 items-center rounded-md bg-main-10 px-4 text-sm font-bold text-white transition hover:bg-main-11"
            >
              프로젝트 상세 보기
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => router.push(appRoutes.mypageProjects)}
            className="inline-flex h-10 items-center gap-2 rounded-md bg-slate-200 px-4 text-sm font-bold text-slate-800"
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            프로젝트 모음으로 돌아가기
          </button>
        </div>
      </div>
    );
  }

  if (effectiveLoadState === "not-found") {
    return (
      <div
        role="alert"
        className="rounded-lg border border-slate-200 bg-white p-10"
      >
        <p className="text-lg font-bold text-slate-950">
          대상을 찾을 수 없습니다
        </p>
        <p className="mt-2 text-sm text-slate-700">
          {errorMessage || "요청한 프로젝트를 찾을 수 없습니다."}
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => setReloadNonce((value) => value + 1)}
            className="inline-flex h-10 items-center gap-2 rounded-md border border-slate-300 bg-white px-4 text-sm font-bold text-slate-800 transition hover:bg-slate-50"
          >
            <RotateCw className="size-4" aria-hidden="true" />
            다시 불러오기
          </button>
          <button
            type="button"
            onClick={() => router.push(appRoutes.mypageProjects)}
            className="inline-flex h-10 items-center gap-2 rounded-md bg-main-10 px-4 text-sm font-bold text-white"
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            프로젝트 모음으로 돌아가기
          </button>
        </div>
      </div>
    );
  }

  if (effectiveLoadState === "error") {
    return (
      <div
        role="alert"
        className="rounded-lg border border-red-200 bg-white p-10"
      >
        <p className="text-lg font-bold text-red-700">
          프로젝트 정보를 불러오지 못했습니다
        </p>
        <p className="mt-2 text-sm text-slate-700">{errorMessage}</p>
        <div className="mt-6 flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => setReloadNonce((value) => value + 1)}
            className="inline-flex h-10 items-center gap-2 rounded-md border border-slate-300 bg-white px-4 text-sm font-bold text-slate-800 transition hover:bg-slate-50"
          >
            <RotateCw className="size-4" aria-hidden="true" />
            다시 시도
          </button>
          <button
            type="button"
            onClick={() => router.push(appRoutes.mypageProjects)}
            className="inline-flex h-10 items-center gap-2 rounded-md bg-main-10 px-4 text-sm font-bold text-white"
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            프로젝트 모음으로 돌아가기
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
      <form
        onSubmit={handleFormSubmit}
        className="grid gap-10 lg:grid-cols-[1fr_360px]"
      >
        <section className="space-y-12">
          {originIssue ? (
            <div
              role="alert"
              className="rounded-lg border border-amber-300 bg-amber-50 p-5 text-sm leading-6 text-amber-950"
            >
              <p className="font-extrabold">
                {originIssue === "thumbnail-deleted-asset" ||
                originIssue === "content-deleted-asset"
                  ? "이미 삭제된 프로젝트 파일 주소가 감지되어 저장을 차단합니다"
                  : "임시 표시용 이미지 URL이 감지되어 원본 자동 덮어쓰기를 차단합니다"}
              </p>
              <p className="mt-1">
                {originIssue === "thumbnail-deleted-asset"
                  ? "이미 삭제된 파일 주소는 대표 이미지로 저장할 수 없습니다. 새 대표 이미지를 업로드하거나 다른 주소를 입력해주세요."
                  : originIssue === "content-deleted-asset"
                    ? "본문에 이미 삭제된 프로젝트 파일 주소가 포함되어 있습니다. 해당 이미지 참조를 제거한 뒤 저장해주세요."
                    : originIssue === "thumbnail-ephemeral"
                      ? "대표 이미지 주소에 브라우저 임시 주소(blob/data) 또는 본문·첨부용으로 업로드한 임시 파일 주소가 포함되어 있어 저장할 수 없습니다. 대표 이미지 파일 업로드를 사용하거나 유효한 이미지 주소를 지정해주세요."
                      : originIssue === "description-ephemeral"
                        ? "프로젝트 요약 설명에 브라우저 임시 주소(blob/data)가 포함되어 있어 저장을 중단합니다."
                        : originIssue === "title-ephemeral" ||
                            originIssue === "tags-ephemeral"
                          ? "제목 또는 태그에 브라우저 임시 주소(blob/data)가 포함되어 있어 저장을 중단합니다."
                          : "본문에 브라우저 임시 주소(blob/data)가 포함되어 있어 저장을 중단합니다. 이미지 삽입 버튼으로 파일을 업로드해주세요."}
              </p>
            </div>
          ) : null}

          <div className="rounded-lg bg-white p-6 shadow-sm ring-1 ring-slate-200 sm:p-10">
            <div className="space-y-8">
              <div>
                <label
                  htmlFor="project-title"
                  className="text-sm font-bold text-main-10"
                >
                  프로젝트 제목
                </label>
                <input
                  id="project-title"
                  value={title}
                  onChange={(event) => {
                    setTitle(event.target.value);
                    if (fieldFeedback?.field === "title") {
                      setFieldFeedback(null);
                    }
                  }}
                  aria-invalid={fieldFeedback?.field === "title" || undefined}
                  placeholder="프로젝트 제목을 입력하세요"
                  className="mt-3 h-14 w-full border border-slate-400 bg-white px-3 text-xl font-semibold text-slate-950 outline-none transition focus:border-main-10 focus:ring-2 focus:ring-main-20"
                />
                {fieldFeedback?.field === "title" ? (
                  <p className="mt-2 text-sm font-semibold text-red-700">
                    {fieldFeedback.message}
                  </p>
                ) : null}
              </div>

              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="project-description"
                    className="text-sm font-bold text-main-10"
                  >
                    프로젝트 요약 설명
                  </label>
                  <span className="text-xs font-medium text-slate-600">
                    최대 {MAX_PROJECT_DESCRIPTION_LENGTH.toLocaleString("ko-KR")}자
                    {mode === "create" && !hasCustomDescription
                      ? " · 미입력 시 본문 요약 자동 반영"
                      : ""}
                  </span>
                </div>
                <textarea
                  id="project-description"
                  rows={3}
                  value={description}
                  onChange={(event) => {
                    setHasCustomDescription(true);
                    setDescription(event.target.value);
                    if (fieldFeedback?.field === "description") {
                      setFieldFeedback(null);
                    }
                  }}
                  aria-invalid={
                    fieldFeedback?.field === "description" || undefined
                  }
                  placeholder={
                    mode === "create"
                      ? getMarkdownSummary(content) ||
                        "목록과 상세 상단에 표시할 프로젝트 요약 설명을 입력하세요."
                      : "프로젝트 요약 설명을 입력하세요."
                  }
                  className="mt-3 w-full border border-slate-400 bg-white p-3 text-sm leading-6 text-slate-950 outline-none transition placeholder:text-slate-500 focus:border-main-10 focus:ring-2 focus:ring-main-20"
                />
                {fieldFeedback?.field === "description" ? (
                  <p className="mt-2 text-sm font-semibold text-red-700">
                    {fieldFeedback.message}
                  </p>
                ) : null}
              </div>

              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="project-thumbnail"
                    className="text-sm font-bold text-main-10"
                  >
                    대표 이미지 주소
                  </label>
                  <span className="text-xs font-medium text-slate-600">
                    공개 등록 시 필수 · 최대{" "}
                    {MAX_PROJECT_THUMBNAIL_LENGTH.toLocaleString("ko-KR")}자
                  </span>
                </div>
                <div className="mt-3 flex flex-col gap-3 sm:flex-row">
                  <input
                    id="project-thumbnail"
                    value={thumbnail}
                    disabled={
                      isUploading ||
                      isSaving ||
                      isFilesLoading ||
                      isDeletingAnyFile
                    }
                    onChange={(event) => {
                      thumbnailEditSeqRef.current += 1;
                      setThumbnail(event.target.value);
                      if (fieldFeedback?.field === "thumbnail") {
                        setFieldFeedback(null);
                      }
                    }}
                    aria-invalid={
                      fieldFeedback?.field === "thumbnail" || undefined
                    }
                    placeholder="대표 이미지 파일을 업로드하거나 이미지 URL을 입력하세요 (초안 저장은 비워둘 수 있음)"
                    className="h-12 min-w-0 flex-1 border border-slate-400 bg-white px-3 text-sm font-medium text-slate-950 outline-none transition placeholder:text-slate-500 focus:border-main-10 focus:ring-2 focus:ring-main-20 disabled:bg-slate-50 disabled:text-slate-500"
                  />
                  <button
                    type="button"
                    disabled={
                      isUploading ||
                      isSaving ||
                      isFilesLoading ||
                      isDeletingAnyFile
                    }
                    onClick={() => thumbnailInputRef.current?.click()}
                    className="inline-flex h-12 shrink-0 items-center justify-center gap-2 rounded-md border border-slate-300 bg-white px-4 text-sm font-bold text-slate-800 transition hover:bg-slate-50 disabled:opacity-50"
                  >
                    <ImagePlus className="size-4" aria-hidden="true" />
                    대표 이미지 파일 업로드
                  </button>
                </div>
                <p className="mt-2 text-xs leading-5 text-slate-600">
                  대표 이미지 파일을 업로드하면 주소가 자동 반영됩니다. 서버에서 S3 기준으로 저장하며 조회 시 30분마다 유효 주소로 갱신합니다.
                </p>
                {thumbnailPreviewAsset ? (
                  <div className="mt-3 flex items-center gap-3 rounded border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
                    <FileImage
                      className="size-5 shrink-0 text-main-10"
                      aria-hidden="true"
                    />
                    <span className="min-w-0 flex-1 truncate font-semibold">
                      업로드된 대표 이미지 미리보기: {thumbnailPreviewAsset.name}{" "}
                      (파일 ID #{thumbnailPreviewAsset.fileId})
                    </span>
                  </div>
                ) : null}
                {fieldFeedback?.field === "thumbnail" ? (
                  <p className="mt-2 text-sm font-semibold text-red-700">
                    {fieldFeedback.message}
                  </p>
                ) : null}
              </div>

              <div>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label
                    htmlFor="project-content"
                    className="text-sm font-bold text-main-10"
                  >
                    본문
                  </label>
                  <span className="text-xs font-medium text-slate-600">
                    원문 최대{" "}
                    {MAX_PROJECT_CONTENT_LENGTH.toLocaleString("ko-KR")}자 · 공개
                    등록 시 공백 제외 최소 {MIN_PROJECT_PUBLISH_CONTENT_LENGTH}자
                  </span>
                </div>

                <RichMarkdownEditor
                  ref={richEditorRef}
                  id="project-content"
                  value={content}
                  disabled={isUploading || isFilesLoading || isDeletingAnyFile}
                  onChange={(nextContent) => {
                    setContent(nextContent);
                    if (fieldFeedback?.field === "content") {
                      setFieldFeedback(null);
                    }
                  }}
                  onImageButtonClick={() => imageInputRef.current?.click()}
                />
                {fieldFeedback?.field === "content" ? (
                  <p className="mt-2 text-sm font-semibold text-red-700">
                    {fieldFeedback.message}
                  </p>
                ) : null}
                <input
                  ref={imageInputRef}
                  type="file"
                  accept={imageAcceptValue}
                  className="hidden"
                  onChange={handleInlineImageChange}
                />
                <input
                  ref={thumbnailInputRef}
                  type="file"
                  accept={imageAcceptValue}
                  className="hidden"
                  onChange={handleThumbnailFileChange}
                />
              </div>
            </div>
          </div>

          <section className="space-y-6">
            <div>
              <h2 className="text-2xl font-extrabold text-slate-950">
                태그 설정
              </h2>
              <p className="mt-3 text-sm leading-6 text-slate-600">
                프로젝트를 가장 잘 나타내는 키워드를 선택하거나 입력하세요. (각
                1~{MAX_PROJECT_TAG_LENGTH}자, 최대 {MAX_PROJECT_TAG_COUNT}개)
              </p>
            </div>

            <div className="rounded-lg bg-white p-6 shadow-sm ring-1 ring-slate-100">
              <p className="mb-4 text-xs font-semibold text-slate-600">
                추천 태그
              </p>
              <div className="flex flex-wrap gap-3">
                {recommendedTags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => addTag(tag)}
                    className={cn(
                      "inline-flex h-9 items-center rounded px-4 text-sm font-semibold transition",
                      tags.includes(tag)
                        ? "bg-main-21 text-main-10"
                        : "bg-slate-100 text-slate-700 hover:bg-main-22 hover:text-main-10",
                    )}
                  >
                    #{tag}
                  </button>
                ))}
              </div>
            </div>

            <div className="relative">
              <Tag
                className="pointer-events-none absolute left-4 top-1/2 size-5 -translate-y-1/2 text-slate-500"
                aria-hidden="true"
              />
              <input
                aria-label="새 태그 입력"
                aria-invalid={fieldFeedback?.field === "tags" || undefined}
                value={tagInput}
                onChange={(event) => setTagInput(event.target.value)}
                onKeyDown={handleTagKeyDown}
                placeholder="새로운 태그 입력 후 Enter... (최대 10자)"
                className="h-14 w-full border border-slate-400 bg-white pl-12 pr-4 text-sm font-medium outline-none transition placeholder:text-slate-500 focus:border-main-10 focus:ring-2 focus:ring-main-20"
              />
            </div>

            {fieldFeedback?.field === "tags" ? (
              <p className="text-sm font-semibold text-red-700">
                {fieldFeedback.message}
              </p>
            ) : null}

            <div className="flex min-h-8 flex-wrap gap-2">
              {tags.map((tag, index) => (
                <button
                  key={`${tag}-${index}`}
                  type="button"
                  onClick={() => removeTagAt(index)}
                  className="inline-flex h-8 items-center gap-2 rounded bg-main-10 px-3 text-sm font-bold text-white"
                >
                  {tag.startsWith("#") ? tag : `#${tag}`}
                  <X className="size-3.5" aria-hidden="true" />
                  <span className="sr-only">{tag} 태그 삭제</span>
                </button>
              ))}
            </div>
          </section>

          <section className="space-y-6">
            <h2 className="flex items-center gap-2 text-2xl font-extrabold text-slate-950">
              <FileImage className="size-6 text-main-10" aria-hidden="true" />
              에셋 및 이미지 관리
            </h2>

            <div className="grid gap-6 md:grid-cols-[1fr_1fr]">
                <div
                  onDragOver={handleDragOver}
                  onDrop={handleDrop}
                  aria-disabled={
                    isUploading || isSaving || isFilesLoading || isDeletingAnyFile
                  }
                  className="flex min-h-60 flex-col items-center justify-center border-2 border-dashed border-slate-200 bg-white px-6 text-center transition hover:border-main-20"
                >
                  <input
                    ref={assetInputRef}
                    type="file"
                    multiple
                    accept={imageAcceptValue}
                    className="hidden"
                    onChange={handleAssetInputChange}
                  />
                  <button
                    type="button"
                    onClick={() => assetInputRef.current?.click()}
                    disabled={
                      isUploading ||
                      isSaving ||
                      isFilesLoading ||
                      isDeletingAnyFile
                    }
                  className="mb-6 inline-flex size-16 items-center justify-center rounded-lg bg-main-21 text-main-10 disabled:opacity-50"
                >
                  <UploadCloud className="size-7" aria-hidden="true" />
                  <span className="sr-only">파일 선택</span>
                </button>
                <p className="text-base font-bold text-slate-950">
                  클릭하거나 파일을 드래그하세요
                </p>
                <p className="mt-2 text-sm text-slate-600">
                  PNG, JPG, JPEG 이미지 (최대 100MB)
                </p>
              </div>

              <div className="min-h-60 bg-slate-100 p-6">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-slate-600">
                    업로드된 파일 ({uploadedAssets.length})
                  </p>
                  {Boolean(draftProjectId ?? projectId) ? (
                    <button
                      type="button"
                      disabled={isUploading || isSaving || isFilesLoading}
                      onClick={() => void handleRetryLoadFiles()}
                      className="inline-flex h-8 items-center gap-1.5 rounded border border-slate-300 bg-white px-2.5 text-xs font-bold text-slate-800 transition hover:bg-slate-50 disabled:opacity-50"
                    >
                      <RotateCw className="size-3.5" aria-hidden="true" />
                      파일 목록 새로고침
                    </button>
                  ) : null}
                </div>

                {filesLoadState === "loading" ? (
                  <div
                    role="status"
                    className="flex min-h-36 items-center justify-center rounded border border-slate-200 bg-white px-4 text-sm font-medium text-slate-700"
                  >
                    파일 목록을 불러오는 중입니다...
                  </div>
                ) : null}

                {filesLoadState === "error" ? (() => {
                  const isFilesUnauthorized = isUnauthorizedStatusOrCode(
                    filesError?.status,
                    filesError?.code,
                  );
                  const isFilesForbidden =
                    filesError?.status === 403 ||
                    filesError?.code === "PROJECT_FORBIDDEN";
                  const isFilesNotFound =
                    filesError?.status === 404 ||
                    filesError?.code === "PROJECT_NOT_FOUND" ||
                    filesError?.code === "NOT_FOUND";

                  const filesErrorTitle = isFilesUnauthorized
                    ? "로그인이 만료되어 파일 목록을 불러오지 못했습니다"
                    : isFilesForbidden
                      ? "프로젝트 소유자(OWNER)만 파일 목록을 관리할 수 있습니다"
                      : isFilesNotFound
                        ? "프로젝트 또는 파일 대상을 찾을 수 없습니다"
                        : "파일 목록을 불러오지 못했습니다";

                  const filesErrorDescription = isFilesUnauthorized
                    ? "세션이 만료되었거나 로그인이 필요합니다. 현재 편집 경로를 유지한 채 로그인 화면으로 이동할 수 있습니다."
                    : isFilesForbidden
                      ? "현재 계정에는 파일 목록을 관리할 프로젝트 소유자(OWNER) 권한이 없습니다. 계정을 확인한 뒤 다시 시도해주세요."
                      : isFilesNotFound
                        ? "대상 프로젝트 또는 파일이 삭제되었거나 접근할 수 없는 상태입니다. 프로젝트 상태를 확인한 뒤 다시 불러올 수 있습니다."
                        : filesError?.message ||
                          "일시적인 오류로 기존 업로드 파일 목록을 확인하지 못했습니다.";

                  return (
                    <div
                      role="alert"
                      data-error-status={filesError?.status}
                      data-error-code={filesError?.code}
                      className="mb-4 rounded border border-red-300 bg-red-50 p-4 text-sm text-red-900"
                    >
                      <p className="font-bold">{filesErrorTitle}</p>
                      <p className="mt-1 leading-6">{filesErrorDescription}</p>
                      <div className="mt-3 flex flex-wrap gap-2">
                        {isFilesUnauthorized ? (
                          <button
                            type="button"
                            onClick={goToLogin}
                            className="inline-flex h-9 items-center rounded bg-main-10 px-3 text-xs font-bold text-white transition hover:bg-main-11"
                          >
                            로그인하기
                          </button>
                        ) : null}
                        <button
                          type="button"
                          disabled={isUploading || isSaving}
                          onClick={() => void handleRetryLoadFiles()}
                          className="inline-flex h-9 items-center gap-1.5 rounded border border-red-300 bg-white px-3 text-xs font-bold text-slate-900 transition hover:bg-slate-50 disabled:opacity-50"
                        >
                          <RotateCw className="size-3.5" aria-hidden="true" />
                          파일 목록 다시 불러오기
                        </button>
                      </div>
                    </div>
                  );
                })() : null}

                {uploadedAssets.length > 0 ? (
                  <ul className="space-y-3">
                    {uploadedAssets.map((asset) => {
                      const isDeleting = deletingFileIds.includes(asset.fileId);

                      return (
                        <li
                          key={asset.fileId}
                          className="flex min-h-12 items-center justify-between gap-3 rounded bg-white px-4 py-3"
                        >
                          <div className="flex min-w-0 items-center gap-3">
                            <FileImage
                              className="size-5 shrink-0 text-main-10"
                              aria-hidden="true"
                            />
                            <div className="min-w-0">
                              <p className="truncate text-sm font-semibold text-slate-800">
                                {asset.name}
                              </p>
                              <p className="text-xs text-slate-600">
                                #{asset.fileId} · {formatFileSize(asset.size)}
                              </p>
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={isDeleting || isSaving || isFilesLoading}
                            onClick={() => void handleDeleteAsset(asset)}
                            aria-label={`${asset.name} (#${asset.fileId}) 제거`}
                            className="inline-flex size-7 shrink-0 items-center justify-center rounded text-slate-600 hover:bg-slate-100 hover:text-slate-950 disabled:opacity-40"
                          >
                            <X className="size-4" aria-hidden="true" />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : filesLoadState === "loaded" ? (
                  <div className="flex min-h-36 items-center justify-center rounded border border-dashed border-slate-200 bg-white text-sm text-slate-600">
                    아직 업로드된 파일이 없습니다.
                  </div>
                ) : null}
              </div>
            </div>
          </section>
        </section>

        <div className="lg:sticky lg:top-24 lg:self-start">
          <div className="rounded-lg bg-white p-8 shadow-lg shadow-slate-200/70 ring-1 ring-slate-200">
            {mode === "create" ? (
              <button
                type="button"
                onClick={() => setIsPublic((currentValue) => !currentValue)}
                aria-pressed={isPublic}
                className={cn(
                  "mb-6 flex w-full items-center justify-between gap-4 rounded-lg border px-4 py-4 text-left transition",
                  isPublic
                    ? "border-main-20 bg-main-22 text-main-10"
                    : "border-slate-200 bg-slate-50 text-slate-700",
                )}
              >
                <span className="flex min-w-0 items-center gap-3">
                  <span
                    className={cn(
                      "inline-flex size-10 shrink-0 items-center justify-center rounded-md",
                      isPublic ? "bg-white" : "bg-white text-slate-500",
                    )}
                  >
                    {isPublic ? (
                      <Globe2 className="size-5" aria-hidden="true" />
                    ) : (
                      <Lock className="size-5" aria-hidden="true" />
                    )}
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm font-extrabold">
                      {isPublic ? "공개 등록" : "비공개 초안 저장"}
                    </span>
                    <span className="mt-1 block text-xs font-medium leading-5 text-slate-700">
                      {isPublic
                        ? "등록하면 프로젝트 모음에 공개 발행됩니다."
                        : "새 초안을 발행하지 않고 내 프로젝트 모음에만 저장합니다."}
                    </span>
                  </span>
                </span>
                <span
                  className={cn(
                    "relative h-6 w-11 shrink-0 rounded-full transition",
                    isPublic ? "bg-main-10" : "bg-slate-300",
                  )}
                  aria-hidden="true"
                >
                  <span
                    className={cn(
                      "absolute top-1 size-4 rounded-full bg-white transition",
                      isPublic ? "left-6" : "left-1",
                    )}
                  />
                </span>
              </button>
            ) : null}

            {draftProjectId ? (
              <p className="mb-4 rounded bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700">
                작업 중인 프로젝트 ID: #{draftProjectId}
              </p>
            ) : null}

            <h2 className="text-xl font-extrabold text-slate-950">
              저장 및 등록
            </h2>
            <div className="mt-6 h-px bg-slate-200" />

            <div className="mt-8 space-y-5">
              <label className="block">
                <span className="text-xs font-semibold text-slate-600">
                  제작 연도
                </span>
                <select
                  value={productionYear}
                  onChange={(event) => setProductionYear(event.target.value)}
                  className="mt-2 h-12 w-full border border-slate-400 bg-white px-3 text-sm font-medium text-slate-900 outline-none focus:border-main-10 focus:ring-2 focus:ring-main-20"
                >
                  {years.map((year) => (
                    <option key={year} value={year}>
                      {year}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block">
                <span className="text-xs font-semibold text-slate-600">
                  해당 학기
                </span>
                <select
                  value={term}
                  onChange={(event) => setTerm(event.target.value)}
                  className="mt-2 h-12 w-full border border-slate-400 bg-white px-3 text-sm font-medium text-slate-900 outline-none focus:border-main-10 focus:ring-2 focus:ring-main-20"
                >
                  <option value="1">1</option>
                  <option value="2">2</option>
                </select>
              </label>

              <label className="block">
                <span className="text-xs font-semibold text-slate-600">
                  소속 학과
                </span>
                <select
                  value={department}
                  onChange={(event) =>
                    setDepartment(event.target.value as Department)
                  }
                  className="mt-2 h-12 w-full border border-slate-400 bg-white px-3 text-sm font-medium text-slate-900 outline-none focus:border-main-10 focus:ring-2 focus:ring-main-20"
                >
                  {departments.map((departmentName) => (
                    <option key={departmentName} value={departmentName}>
                      {departmentName}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="mt-8 h-px bg-slate-200" />

            {notice && (
              <p
                role="status"
                className="mt-5 rounded bg-slate-50 px-3 py-2 text-sm leading-6 text-slate-800"
              >
                {notice}
              </p>
            )}

            <div className="mt-6 space-y-3">
              {mode === "create" ? (
                <button
                  type="button"
                  disabled={
                    isSaving ||
                    isUploading ||
                    isInsertingInlineImage ||
                    isDeletingAnyFile
                  }
                  onClick={() => void handleDraftSave()}
                  className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-lg bg-slate-200 px-4 text-base font-bold text-slate-800 transition hover:bg-slate-300 disabled:opacity-50"
                >
                  <Save className="size-5" aria-hidden="true" />
                  {savingAction === "draft" ? "임시 저장 중..." : "임시 저장"}
                </button>
              ) : null}

              <button
                type="submit"
                disabled={
                  isSaving ||
                  isUploading ||
                  isInsertingInlineImage ||
                  isDeletingAnyFile
                }
                className="inline-flex h-14 w-full items-center justify-center gap-2 rounded-lg bg-main-10 px-4 text-base font-bold text-white shadow-sm transition hover:bg-main-11 disabled:opacity-50"
              >
                {mode === "edit" ? (
                  <Save className="size-5" aria-hidden="true" />
                ) : isPublic ? (
                  <UploadCloud className="size-5" aria-hidden="true" />
                ) : (
                  <Lock className="size-5" aria-hidden="true" />
                )}
                {savingAction === "save"
                  ? "저장 중..."
                  : savingAction === "publish"
                    ? "등록 중..."
                    : savingAction === "verify-handoff"
                      ? "초안 보관 중..."
                      : savingAction === "draft" && !isPublic
                        ? "저장 중..."
                        : mode === "edit"
                          ? "수정 저장"
                          : isPublic
                            ? "등록하기"
                            : "비공개 저장"}
              </button>

              <button
                type="button"
                disabled={isSaving}
                onClick={() => router.push(appRoutes.mypageProjects)}
                className="h-12 w-full rounded-lg bg-slate-200 px-4 text-base font-bold text-slate-800 transition hover:bg-slate-300 disabled:opacity-50"
              >
                취소
              </button>
            </div>
          </div>
        </div>
      </form>

      <ProjectEditorErrorDialog
        error={dialogError}
        onClose={() => setDialogError(null)}
        onLogin={goToLogin}
        onVerifyEmail={() => void goToVerifyEmail()}
        onReloadFiles={() => {
          setDialogError(null);
          void handleRetryLoadFiles();
        }}
      />
    </>
  );
}
