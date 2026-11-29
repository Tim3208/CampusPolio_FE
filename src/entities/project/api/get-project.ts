import "../model/register-mock-contract"

import { apiRequest, type ApiRequestInit } from "@/shared/api"

import type { ProjectDetail } from "../model/types"

/**
 * 프로젝트 상세 정보를 조회한다.
 * @param projectId 조회할 프로젝트 ID
 * @param init 서버 컴포넌트에서 인증 쿠키나 cache 옵션을 전달하기 위한 fetch 설정
 * @returns 프로젝트 상세 정보
 */
export async function getProject(
  projectId: number,
  init: Pick<ApiRequestInit, "cache" | "headers"> = {}
) {
  const response = await apiRequest<ProjectDetail>(
    `/api/projects/${projectId}` as `/${string}`,
    {
      ...init,
      cache: "no-store",
      method: "GET",
    }
  )

  if (!response.data) {
    throw new Error("프로젝트 상세 응답이 비어 있습니다.")
  }

  return response.data
}
