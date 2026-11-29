import type { ApiResponse } from "./types"

export type MockSessionActor = {
  id: number
  email: string
  universityVerified: boolean
}

export type MockPortfolioProjectSummary = {
  projectId: number
  title: string
  description: string
  thumbnailUrl: string | null
  isPubliclyPublished: boolean
}

export type MockProjectRequestContext = {
  url: URL
  method: string
  body?: unknown
  actor: MockSessionActor | null
  requireActor: () => MockSessionActor
  getOwnerDisplayName: () => string
}

export type MockProjectService = {
  handleRequest: (
    context: MockProjectRequestContext
  ) => ApiResponse<unknown> | undefined
  findProjectSummary: (
    projectId: number
  ) => MockPortfolioProjectSummary | undefined
}

const mockProjectServiceGlobalKey = "__CAMPUSPOLIO_MOCK_PROJECT_SERVICE__"

/**
 * 상위 `entities/project` 계층이 소유하는 프로젝트 전용 Mock 처리기를 공유 런타임에 등록한다.
 * @param service 프로젝트 권한·검색·쓰기·파일 Mock 처리기
 */
export function registerMockProjectService(service: MockProjectService) {
  const globalHolder = globalThis as typeof globalThis & {
    [mockProjectServiceGlobalKey]?: MockProjectService
  }

  globalHolder[mockProjectServiceGlobalKey] = service
}

/**
 * 등록된 프로젝트 전용 Mock 처리기를 반환한다.
 * @returns 등록된 프로젝트 Mock 처리기 또는 미등록 시 undefined
 */
export function getMockProjectService(): MockProjectService | undefined {
  const globalHolder = globalThis as typeof globalThis & {
    [mockProjectServiceGlobalKey]?: MockProjectService
  }

  return globalHolder[mockProjectServiceGlobalKey]
}
