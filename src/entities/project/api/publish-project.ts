import "../model/register-mock-contract"

import { ApiError, apiRequest } from "@/shared/api"

import type {
  ProjectPublishPayload,
  ProjectPublishResult,
} from "../model/types"
import {
  validateProjectWritePayload,
  type ProjectWriteValidationOptions,
} from "../model/write-contract"

/**
 * 프로젝트 다섯 필드를 검증한 뒤 한 번의 요청으로 전체 저장 및 공개 발행한다.
 * @param projectId 발행할 프로젝트 ID
 * @param payload 제목, 설명, 본문, 대표 이미지, 태그 다섯 필드
 * @param options 알려진 임시 URL 집합 등 쓰기 검증 옵션
 * @returns 발행 처리 응답
 */
export async function publishProject(
  projectId: number,
  payload: ProjectPublishPayload,
  options: ProjectWriteValidationOptions = {}
) {
  const validation = validateProjectWritePayload(payload, "publish", options)

  if (!validation.ok) {
    throw new ApiError(
      validation.message,
      400,
      {
        code: validation.code,
        message: validation.message,
        success: false,
      },
      validation.code
    )
  }

  const response = await apiRequest<ProjectPublishResult>(
    `/api/projects/${projectId}/publish` as `/${string}`,
    {
      body: validation.payload,
      method: "POST",
    }
  )

  return response
}
