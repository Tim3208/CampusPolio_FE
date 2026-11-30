import "../model/register-mock-contract"

import { apiRequest } from "@/shared/api"

import type { ProjectFilePurpose, ProjectFileUpload } from "../model/types"

/**
 * 프로젝트 파일을 목적(`purpose`) query와 함께 multipart/form-data로 업로드한다.
 * @param projectId 파일을 연결할 프로젝트 ID
 * @param file 업로드할 파일
 * @param purpose 업로드 목적 (기본값 `CONTENT_IMAGE`)
 * @returns 업로드된 숫자 파일 ID와 서명 URL(대표 이미지·본문 Markdown 이미지에 그대로 사용 가능)
 */
export async function requestProjectFileUpload(
  projectId: number,
  file: File,
  purpose: ProjectFilePurpose = "CONTENT_IMAGE"
) {
  const formData = new FormData()
  formData.append("file", file)
  const params = new URLSearchParams({ purpose })

  const response = await apiRequest<ProjectFileUpload>(
    `/api/projects/${projectId}/files?${params.toString()}` as `/${string}`,
    {
      body: formData,
      method: "POST",
    }
  )

  if (!response.data) {
    throw new Error("파일 업로드 URL 응답이 비어 있습니다.")
  }

  return response.data
}
