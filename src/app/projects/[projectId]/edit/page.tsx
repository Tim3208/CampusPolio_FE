import { headers } from "next/headers"
import { notFound, redirect } from "next/navigation"

import {
  getProject,
  getProjectFiles,
  isProjectOwner,
  type ProjectDetail,
  type ProjectFile,
} from "@/entities/project"
import { getCurrentUser, type User } from "@/entities/user"
import {
  ApiError,
  extractAccessTokenCookiePair,
  getServerAccessTokenHeaders,
} from "@/shared/api"
import {
  appRoutes,
  getProjectEditPath,
  mockConfig,
  queryParams,
} from "@/shared/config"
import {
  ProjectEditorPage,
  type ProjectEditorAccessIssue,
  type ProjectEditorFilesLoadError,
} from "@/widgets/project"

type PageProps = {
  params: Promise<{
    projectId: string
  }>
}

export const dynamic = "force-dynamic"

/**
 * 프로젝트 수정 진입 시 로그인 여부, 프로젝트 존재 여부, OWNER 권한, 초기 파일 목록을 순서대로 확인한다.
 * @param projectId 수정할 프로젝트 ID
 * @returns 편집 초기 데이터, 파일 조회 실패 정보, 또는 접근 차단 사유
 */
async function resolveEditEditorAccess(projectId: number): Promise<{
  user?: User
  project?: ProjectDetail
  files?: ProjectFile[]
  filesError?: ProjectEditorFilesLoadError
  accessIssue?: ProjectEditorAccessIssue
}> {
  const nextPath = getProjectEditPath(projectId)
  const loginParams = new URLSearchParams({ [queryParams.next]: nextPath })
  const requestHeaders = await headers()
  const rawCookie = requestHeaders.get("cookie")

  if (!extractAccessTokenCookiePair(rawCookie)) {
    redirect(`${appRoutes.login}?${loginParams.toString()}`)
  }

  const authHeaders = getServerAccessTokenHeaders(rawCookie)

  if (!mockConfig.useMockApi && !authHeaders) {
    return {
      accessIssue: {
        kind: "temporary-error",
        title: "백엔드 연결을 확인하지 못했습니다",
        message:
          "API 서버 주소가 설정되지 않아 편집 권한을 확인할 수 없습니다. 잠시 후 다시 시도해주세요.",
        retryHref: nextPath,
      },
    }
  }

  let user: User

  try {
    user = await getCurrentUser({
      cache: "no-store",
      ...(authHeaders ? { headers: authHeaders } : {}),
    })
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      redirect(`${appRoutes.login}?${loginParams.toString()}`)
    }

    return {
      accessIssue: {
        kind: "temporary-error",
        title: "로그인 상태를 일시적으로 확인하지 못했습니다",
        message:
          error instanceof Error
            ? error.message
            : "서버 오류로 사용자 정보를 불러오지 못했습니다. 잠시 후 다시 시도해주세요.",
        retryHref: nextPath,
      },
    }
  }

  let project: ProjectDetail

  try {
    project = await getProject(
      projectId,
      authHeaders ? { headers: authHeaders } : undefined
    )
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      notFound()
    }

    if (error instanceof ApiError && error.status === 401) {
      redirect(`${appRoutes.login}?${loginParams.toString()}`)
    }

    return {
      accessIssue: {
        kind: "temporary-error",
        title: "프로젝트 정보를 불러오지 못했습니다",
        message:
          error instanceof Error
            ? error.message
            : "프로젝트 상세 조회 중 일시적인 오류가 발생했습니다.",
        retryHref: nextPath,
      },
    }
  }

  if (!isProjectOwner(project, user.id)) {
    return {
      accessIssue: {
        kind: "forbidden",
        title: "프로젝트 소유자만 수정할 수 있습니다",
        message:
          "프로젝트를 열람할 수 있더라도 정보 수정·발행·파일 관리는 소유자(OWNER)만 수행할 수 있습니다.",
      },
    }
  }

  let files: ProjectFile[] | undefined
  let filesError: ProjectEditorFilesLoadError | undefined

  try {
    files = await getProjectFiles(
      projectId,
      authHeaders ? { headers: authHeaders } : undefined
    )
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      redirect(`${appRoutes.login}?${loginParams.toString()}`)
    }

    files = undefined
    filesError = {
      code:
        error instanceof ApiError
          ? error.code ?? error.response?.code
          : undefined,
      message:
        error instanceof Error && error.message
          ? error.message
          : "기존 업로드 파일 목록을 불러오지 못했습니다.",
      status: error instanceof ApiError ? error.status : undefined,
    }
  }

  return {
    files,
    filesError,
    project,
    user,
  }
}

/**
 * 기존 프로젝트 수정 페이지를 렌더링한다.
 * @param props 라우트 params
 * @returns 프로젝트 수정 페이지
 */
export default async function Page({ params }: PageProps) {
  const { projectId } = await params
  const parsedProjectId = Number(projectId)

  if (!Number.isSafeInteger(parsedProjectId) || parsedProjectId <= 0) {
    notFound()
  }

  const { accessIssue, files, filesError, project, user } =
    await resolveEditEditorAccess(parsedProjectId)

  return (
    <ProjectEditorPage
      accessIssue={accessIssue}
      initialFiles={files}
      initialFilesError={filesError}
      initialProject={project}
      initialUser={user}
      mode="edit"
      projectId={parsedProjectId}
    />
  )
}
