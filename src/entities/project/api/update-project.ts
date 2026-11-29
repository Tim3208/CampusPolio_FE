import "../model/register-mock-contract"

import { ApiError, apiRequest } from "@/shared/api"

import type {
  ProjectUpdatePayload,
  ProjectUpdateResult,
} from "../model/types"
import {
  validateProjectWritePayload,
  type ProjectWriteValidationOptions,
} from "../model/write-contract"

/**
 * 프로젝트 다섯 필드를 검증한 뒤 전체 저장(PATCH)한다.
 * @param projectId 저장할 프로젝트 ID
 * @param payload 제목, 설명, 본문, 대표 이미지, 태그 다섯 필드
 * @param options 알려진 임시 URL 집합 등 쓰기 검증 옵션
 * @returns 저장 처리 결과
 */
export async function updateProject(
  projectId: number,
  payload: ProjectUpdatePayload,
  options: ProjectWriteValidationOptions = {}
) {
  const validation = validateProjectWritePayload(payload, "update", options)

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

  const response = await apiRequest<ProjectUpdateResult>(
    `/api/projects/${projectId}` as `/${string}`,
    {
      body: validation.payload,
      method: "PATCH",
    }
  )

  if (!response.data) {
    throw new Error("프로젝트 저장 응답이 비어 있습니다.")
  }

  return response.data
}
