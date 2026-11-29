import { headers } from "next/headers"
import { redirect } from "next/navigation"

import { getCurrentUser, type User } from "@/entities/user"
import {
  ApiError,
  extractAccessTokenCookiePair,
  getServerAccessTokenHeaders,
} from "@/shared/api"
import { appRoutes, mockConfig, queryParams } from "@/shared/config"
import {
  ProjectEditorPage,
  type ProjectEditorAccessIssue,
} from "@/widgets/project"

export const dynamic = "force-dynamic"

/**
 * 새 프로젝트 작성 진입 시 로그인 상태만 확인하고 401과 일시 오류를 분리한다.
 * 미인증 사용자도 초안 생성·저장이 가능하므로 이메일 인증 화면으로 강제 이동하지 않는다.
 * @returns 현재 로그인 사용자 또는 일시 오류 정보
 */
async function resolveCreateEditorAccess(): Promise<{
  user?: User
  accessIssue?: ProjectEditorAccessIssue
}> {
  const nextPath = appRoutes.projectCreate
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
          "API 서버 주소가 설정되지 않아 로그인 상태를 확인할 수 없습니다. 설정을 확인한 뒤 다시 시도해주세요.",
        retryHref: nextPath,
      },
    }
  }

  try {
    const user = await getCurrentUser({
      cache: "no-store",
      ...(authHeaders ? { headers: authHeaders } : {}),
    })

    return { user }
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
            : "서버 응답이 지연되거나 오류가 발생했습니다. 잠시 후 다시 시도해주세요.",
        retryHref: nextPath,
      },
    }
  }
}

/**
 * 새 프로젝트 등록 페이지를 렌더링한다.
 * @returns 프로젝트 등록 페이지
 */
export default async function Page() {
  const { accessIssue, user } = await resolveCreateEditorAccess()

  return (
    <ProjectEditorPage
      accessIssue={accessIssue}
      initialUser={user}
      mode="create"
    />
  )
}
