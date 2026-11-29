import Link from "next/link"

import type { ProjectDetail, ProjectFile } from "@/entities/project"
import type { User } from "@/entities/user"
import {
  ProjectEditorForm,
  type ProjectEditorFilesLoadError,
} from "@/features/project/project-editor"
import { appRoutes, getProjectDetailPath } from "@/shared/config"

export type ProjectEditorAccessIssue = {
  kind: "forbidden" | "temporary-error"
  title: string
  message: string
  retryHref?: string
}

export type { ProjectEditorFilesLoadError }

type ProjectEditorPageProps = {
  mode: "create" | "edit"
  projectId?: number
  initialProject?: ProjectDetail
  initialFiles?: ProjectFile[]
  initialFilesError?: string | ProjectEditorFilesLoadError
  initialUser?: User
  accessIssue?: ProjectEditorAccessIssue
}

/**
 * 프로젝트 등록/수정 페이지의 상위 레이아웃과 SSR 접근 차단 안내를 렌더링한다.
 * @param props 등록/수정 모드, 초기 조회 데이터, 접근 차단 정보
 * @returns 프로젝트 편집 페이지 UI
 */
export function ProjectEditorPage({
  accessIssue,
  initialFiles,
  initialFilesError,
  initialProject,
  initialUser,
  mode,
  projectId,
}: ProjectEditorPageProps) {
  return (
    <main className="min-h-screen bg-[#F5F8FB]">
      <section className="mx-auto w-full max-w-7xl px-6 py-14 lg:px-10">
        <Link
          href={appRoutes.mypageProjects}
          className="inline-flex items-center text-sm font-medium text-slate-600 transition hover:text-main-10"
        >
          ← 대시보드로 돌아가기
        </Link>

        <div className="mt-10 mb-12 max-w-3xl">
          <h1 className="text-4xl font-extrabold leading-tight text-main-10 sm:text-5xl">
            프로젝트 등록 및 정보 수정
          </h1>
          <p className="mt-6 text-base leading-8 text-slate-700">
            삼육대학교 캠퍼스폴리오에 귀하의 연구 및 창작물을 기록합니다.
            모든 정보는 아카이브 표준에 맞추어 전시됩니다.
          </p>
        </div>

        {accessIssue ? (
          <div
            role="alert"
            className="rounded-lg border border-slate-200 bg-white p-10 shadow-sm"
          >
            <h2 className="text-xl font-extrabold text-slate-950">
              {accessIssue.title}
            </h2>
            <p className="mt-3 text-sm leading-6 text-slate-700">
              {accessIssue.message}
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              {accessIssue.retryHref ? (
                <Link
                  href={accessIssue.retryHref}
                  className="inline-flex h-10 items-center rounded-md bg-main-10 px-4 text-sm font-bold text-white transition hover:bg-main-11"
                >
                  다시 시도
                </Link>
              ) : null}
              {projectId ? (
                <Link
                  href={getProjectDetailPath(projectId)}
                  className="inline-flex h-10 items-center rounded-md border border-slate-300 bg-white px-4 text-sm font-bold text-slate-800 transition hover:bg-slate-50"
                >
                  프로젝트 상세 보기
                </Link>
              ) : null}
              <Link
                href={appRoutes.mypageProjects}
                className="inline-flex h-10 items-center rounded-md bg-slate-200 px-4 text-sm font-bold text-slate-800 transition hover:bg-slate-300"
              >
                내 프로젝트 모음으로
              </Link>
            </div>
          </div>
        ) : (
          <ProjectEditorForm
            initialFiles={initialFiles}
            initialFilesError={initialFilesError}
            initialProject={initialProject}
            initialUser={initialUser}
            mode={mode}
            projectId={projectId}
          />
        )}
      </section>
    </main>
  )
}
