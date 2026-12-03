import {
  MAX_PROJECT_THUMBNAIL_LENGTH,
  type ProjectWriteField,
} from "@/entities/project"
import { ApiError } from "@/shared/api"
import { isUnauthorizedStatusOrCode } from "@/shared/config"

import type { ProjectEditorDialogError } from "../ui/project-editor-error-dialog"

export type ProjectEditorErrorContext = "save" | "publish" | "upload" | "delete"

export type MappedProjectEditorError = {
  dialog: ProjectEditorDialogError
  field?: ProjectWriteField
}

/**
 * 서버 ApiError 또는 네트워크 예외를 4절 오류 안내 규약에 맞는 대화상자·필드 위치 정보로 변환한다.
 * @param error 발생한 예외 객체
 * @param context 오류가 발생한 사용자 동작 맥락
 * @returns 대화상자 표시 정보와 수정 위치 필드(있는 경우)
 */
export function mapProjectEditorError(
  error: unknown,
  context: ProjectEditorErrorContext
): MappedProjectEditorError {
  if (error instanceof ApiError) {
    const code = error.code ?? error.response?.code

    if (isUnauthorizedStatusOrCode(error.status, code)) {
      return {
        dialog: {
          action: "login",
          actionLabel: "로그인하기",
          description:
            "로그인이 필요하거나 인증이 만료되었습니다. 현재 초안 경로를 유지한 채 로그인 화면으로 이동할 수 있습니다.",
          title: "로그인이 필요합니다",
        },
      }
    }

    if (
      context === "publish" &&
      error.status === 403 &&
      code === "PROJECT_PUBLISH_FORBIDDEN"
    ) {
      return {
        dialog: {
          action: "verify-email",
          actionLabel: "학교 이메일 인증하기",
          description:
            "프로젝트 공개 등록은 학교 이메일(.ac.kr) 인증을 완료한 뒤 가능합니다. 작성 중인 초안 ID를 유지한 채 인증을 진행할 수 있습니다.",
          title: "학교 이메일 인증이 필요합니다",
        },
      }
    }

    if (code === "PROJECT_FORBIDDEN") {
      return {
        dialog: {
          action: "close",
          actionLabel: "확인",
          description:
            "이 작업은 프로젝트 소유자(OWNER)만 수행할 수 있습니다. 현재 입력한 내용과 파일 목록은 그대로 보존됩니다.",
          title: "소유자 전용 작업입니다",
        },
      }
    }

    if (error.status === 403) {
      return {
        dialog: {
          action: "close",
          actionLabel: "확인",
          description:
            error.message ||
            "요청 권한을 확인하지 못했습니다. 인증 문제로 단정하지 않았으며 현재 입력한 내용과 파일 목록은 그대로 유지됩니다.",
          title: "요청 권한을 확인해주세요",
        },
      }
    }

    if (
      error.status === 404 ||
      code === "PROJECT_NOT_FOUND" ||
      code === "NOT_FOUND"
    ) {
      if (context === "delete") {
        return {
          dialog: {
            action: "reload-files",
            actionLabel: "파일 목록 다시 불러오기",
            description:
              "이미 삭제되었거나 찾을 수 없는 파일입니다. 작성 중인 입력은 그대로 유지한 채 파일 목록을 다시 불러와 최신 상태로 맞출 수 있습니다.",
            title: "대상을 찾을 수 없습니다",
          },
        }
      }

      return {
        dialog: {
          action: "close",
          actionLabel: "확인",
          description:
            context === "upload"
              ? "대상 프로젝트를 찾을 수 없습니다. 파일 목록을 다시 확인하거나 내 프로젝트 모음으로 돌아가세요."
              : "대상 프로젝트를 찾을 수 없습니다. 내 프로젝트 모음으로 돌아가거나 화면을 다시 불러와 상태를 확인해주세요.",
          title: "대상을 찾을 수 없습니다",
        },
      }
    }

    if (code === "PROJECT_TITLE_REQUIRED") {
      return {
        field: "title",
        dialog: {
          action: "close",
          actionLabel: "확인",
          description:
            "프로젝트 제목 입력란을 확인해주세요. 공백을 제외한 제목을 1~255자로 입력해야 합니다.",
          title: "프로젝트 제목이 필요합니다",
        },
      }
    }

    if (code === "PROJECT_THUMBNAIL_REQUIRED") {
      return {
        field: "thumbnail",
        dialog: {
          action: "close",
          actionLabel: "확인",
          description: `대표 이미지 주소 입력란을 확인해주세요. 대표 이미지 파일을 업로드하거나 유효한 이미지 주소(최대 ${MAX_PROJECT_THUMBNAIL_LENGTH.toLocaleString("ko-KR")}자)를 입력해주세요.`,
          title: "대표 이미지가 필요합니다",
        },
      }
    }

    if (code === "PROJECT_THUMBNAIL_INVALID") {
      return {
        field: "thumbnail",
        dialog: {
          action: "close",
          actionLabel: "확인",
          description:
            context === "publish"
              ? "대표 이미지가 삭제되었거나 사용할 수 없는 주소여서 공개 등록하지 않았습니다. 새 대표 이미지를 업로드하거나 올바른 주소를 입력해주세요."
              : "대표 이미지가 삭제되었거나 사용할 수 없는 주소입니다. 새 대표 이미지를 업로드하거나 올바른 주소를 입력한 뒤 저장해주세요.",
          title: "대표 이미지를 확인해주세요",
        },
      }
    }

    if (code === "PROJECT_CONTENT_IMAGE_INVALID") {
      return {
        field: "content",
        dialog: {
          action: "close",
          actionLabel: "확인",
          description:
            context === "publish"
              ? "본문에 삭제되었거나 사용할 수 없는 이미지가 포함되어 있어 공개 등록하지 않았습니다. 초안은 그대로 유지되니 해당 이미지를 제거하거나 다시 업로드한 뒤 시도해주세요."
              : "본문에 삭제되었거나 사용할 수 없는 이미지가 포함되어 있습니다. 기존 저장 내용은 유지되니 해당 이미지를 제거하거나 다시 업로드한 뒤 저장해주세요.",
          title: "본문 이미지를 확인해주세요",
        },
      }
    }

    if (code === "PROJECT_CONTENT_TOO_SHORT") {
      return {
        field: "content",
        dialog: {
          action: "close",
          actionLabel: "확인",
          description:
            "본문 영역을 확인해주세요. 공개 등록하려면 공백·줄바꿈을 제외하고 최소 30자 이상 작성해야 합니다.",
          title: "본문 분량이 부족합니다",
        },
      }
    }

    if (code === "PROJECT_CONTENT_TOO_LONG") {
      return {
        field: "content",
        dialog: {
          action: "close",
          actionLabel: "확인",
          description:
            "본문 영역을 확인해주세요. Markdown 원문은 최대 50,000자까지 저장할 수 있습니다.",
          title: "본문 길이를 초과했습니다",
        },
      }
    }

    if (code === "INVALID_FILE_TYPE") {
      return {
        dialog: {
          action: "close",
          actionLabel: "확인",
          description:
            "지원하지 않는 파일 형식입니다. PNG, JPG, JPEG 이미지 파일만 업로드할 수 있습니다.",
          title: "파일 형식을 확인해주세요",
        },
      }
    }

    if (code === "FILE_SIZE_EXCEEDED") {
      return {
        dialog: {
          action: "close",
          actionLabel: "확인",
          description:
            "파일 용량이 허용 상한(최대 100MB)을 초과했습니다. 더 작은 이미지 파일로 다시 시도해주세요.",
          title: "파일 용량을 초과했습니다",
        },
      }
    }

    if (code === "PROJECT_REVIEW_FILE_LIMIT_EXCEEDED") {
      return {
        dialog: {
          action: "close",
          actionLabel: "확인",
          description:
            error.message ||
            "리뷰용 파일 등록 한도를 초과했습니다. 불필요한 파일을 정리한 뒤 다시 시도해주세요.",
          title: "리뷰 파일 개수를 초과했습니다",
        },
      }
    }

    if (error.status === 400 || code === "INVALID_REQUEST") {
      return {
        dialog: {
          action: "close",
          actionLabel: "확인",
          description:
            error.message
              ? `${error.message} 입력한 내용을 확인한 뒤 다시 시도해주세요.`
              : "입력한 내용을 확인한 뒤 다시 시도해주세요.",
          title: "입력 내용을 확인해주세요",
        },
      }
    }

    return {
      dialog: {
        action: "close",
        actionLabel: "확인",
        description:
          error.message ||
          "일시적인 서버 오류가 발생했습니다. 입력한 내용은 유지되므로 잠시 후 다시 시도해주세요.",
        title: "요청을 처리하지 못했습니다",
      },
    }
  }

  if (context === "publish") {
    return {
      dialog: {
        action: "close",
        actionLabel: "확인",
        description:
          "네트워크 오류로 공개 등록 완료 여부를 확인하지 못했습니다. 중복 전송하지 않았으니 내 프로젝트 목록에서 반영 여부를 먼저 확인하거나 다시 시도해주세요.",
        title: "발행 결과를 확인하지 못했습니다",
      },
    }
  }

  return {
    dialog: {
      action: "close",
      actionLabel: "확인",
      description:
        error instanceof Error && error.message
          ? `${error.message} 잠시 후 다시 시도해주세요.`
          : "네트워크 또는 처리 오류가 발생했습니다. 입력한 내용은 유지되므로 다시 시도해주세요.",
      title: "요청을 처리하지 못했습니다",
    },
  }
}
