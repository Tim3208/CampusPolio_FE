import { registerMockProjectService } from "@/shared/api"

import { projectMockService } from "./mock-project-service"

/**
 * 프로젝트 entity가 소유하는 프로젝트 전용 Mock 처리기를 공유 Mock 런타임에 등록한다.
 */
export function ensureProjectMockContractRegistered() {
  registerMockProjectService(projectMockService)
}

ensureProjectMockContractRegistered()
