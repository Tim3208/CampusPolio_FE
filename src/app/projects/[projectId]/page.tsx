import { headers } from "next/headers"
import { notFound } from "next/navigation"

import { getProject, type ProjectDetail } from "@/entities/project"
import {
  ApiError,
  getServerAccessTokenHeaders,
  logServerQueryError,
  resolveServerQueryError,
} from "@/shared/api"
import { ProjectDetailPage } from "@/widgets/project"

type PageProps = {
  params: Promise<{
    projectId: string
  }>
}

export const dynamic = "force-dynamic"

/**
 * 프로젝트 상세 데이터를 조회하고 상세 화면을 렌더링한다.
 * @param props 라우트 params
 * @returns 프로젝트 상세 페이지 UI
 */
export default async function Page({ params }: PageProps) {
  const { projectId } = await params
  const parsedProjectId = Number(projectId)
  let project: ProjectDetail | undefined
  let errorMessage: string | undefined

  if (!Number.isSafeInteger(parsedProjectId) || parsedProjectId <= 0) {
    notFound()
  }

  const requestHeaders = await headers()
  const authHeaders = getServerAccessTokenHeaders(requestHeaders.get("cookie"))

  try {
    project = await getProject(
      parsedProjectId,
      authHeaders ? { headers: authHeaders } : undefined
    )
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      notFound()
    }

    const resolvedError = resolveServerQueryError(error, {
      fallbackMessage:
        "일시적인 오류로 프로젝트를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.",
      forbiddenMessage: "이 프로젝트에 접근할 권한이 없어요.",
      unauthorizedMessage:
        "로그인이 필요한 프로젝트예요. 로그인 후 다시 시도해 주세요.",
    })
    logServerQueryError("project-detail", error, resolvedError)
    errorMessage = resolvedError.message
  }

  return <ProjectDetailPage errorMessage={errorMessage} project={project} />
}
