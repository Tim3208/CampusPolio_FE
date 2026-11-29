import "../model/register-mock-contract"

import { apiRequest } from "@/shared/api"

/**
 * 프로젝트에 연결된 파일을 서버에서 삭제한다.
 * @param fileId 삭제할 서버 파일 ID
 * @returns 삭제 응답
 */
export async function deleteProjectFile(fileId: number) {
  return apiRequest<void>(`/api/projects/files/${fileId}` as `/${string}`, {
    method: "DELETE",
  })
}
