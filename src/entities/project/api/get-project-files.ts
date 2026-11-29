import "../model/register-mock-contract"

import { apiRequest, type ApiRequestInit } from "@/shared/api"

import type { ProjectFile } from "../model/types"

/**
 * 프로젝트에 등록된 파일 목록을 조회한다.
 * @param projectId 조회할 프로젝트 ID
 * @param init 서버 컴포넌트에서 인증 쿠키나 cache 옵션을 전달하기 위한 fetch 설정
 * @returns 정규화된 프로젝트 파일 배열
 */
export async function getProjectFiles(
  projectId: number,
  init: Pick<ApiRequestInit, "cache" | "headers"> = {}
): Promise<ProjectFile[]> {
  const response = await apiRequest<ProjectFile[]>(
    `/api/projects/${projectId}/files` as `/${string}`,
    {
      ...init,
      cache: "no-store",
      method: "GET",
    }
  )

  if (!Array.isArray(response.data)) {
    throw new Error("프로젝트 파일 목록 응답 형식이 올바르지 않습니다.")
  }

  return response.data.map((file) => ({
    contentType: file.contentType ?? "",
    fileId: file.fileId,
    fileSize: typeof file.fileSize === "number" ? file.fileSize : 0,
    fileUrl: file.fileUrl ?? "",
    originalName: file.originalName ?? "",
  }))
}
