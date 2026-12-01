import {
  authApiPaths,
  authErrorCodes,
  mockConfig,
  type AuthMockState,
} from "@/shared/config"

import { extractAccessTokenCookiePair } from "./cookie"
import {
  getMockProjectService,
  type MockProjectService,
  type MockSessionActor,
} from "./mock-project-contract"
import { ApiError, type ApiResponse } from "./types"

type MockProfile = {
  profileId: number
  userId: number
  name: string
  nickname: string
  bio: string
  major: string
  grade: number | null
  profileImage: string
}

type MockPortfolio = {
  portfolioId: number
  title: string
  slug: string
  description: string
  thumbnailUrl: string | null
  isPublic: boolean
  projectIds: number[]
  createdAt: string
  updatedAt: string
}

type MockPortfoliosPage = {
  content: Array<{
    portfolioId: number
    title: string
    slug: string
    description: string
    thumbnailUrl: string | null
    isPublic: boolean
    projectCount: number
    createdAt: string
    updatedAt: string
  }>
  page: number
  size: number
  totalElements: number
  totalPages: number
}

export type SerializedMockFilePayload = {
  __mockSerializedFile: true
  file?: {
    name: string
    size: number
    type: string
  } | null
}

export type MockApiExecution<TData> = {
  response: ApiResponse<TData>
  issuedAccessToken?: string
  clearAccessToken?: boolean
}

type MockIssuedSession = {
  userId: number
  forceVerified: boolean
}

type MockRuntimeStore = {
  profile: MockProfile | null
  portfolios: MockPortfolio[]
  nextPortfolioId: number
  nextSessionId: number
  issuedSessions: Map<string, MockIssuedSession>
  verifiedUserIds: Set<number>
  loggedOutTokens: Set<string>
}

const mockUsers: Record<AuthMockState, MockSessionActor> = {
  unverified: {
    id: 1,
    email: "user@syu.ac.kr",
    universityVerified: false,
  },
  verified: {
    id: 1,
    email: "user@syu.ac.kr",
    universityVerified: true,
  },
  "invalid-domain": {
    id: 1,
    email: "user@gmail.com",
    universityVerified: false,
  },
}

const initialMockProfile: MockProfile = {
  profileId: 1,
  userId: 1,
  name: "홍길동",
  nickname: "길동이",
  bio: "캠퍼스폴리오에서 학술 프로젝트를 정리하고 있습니다.",
  major: "컴퓨터공학과",
  grade: 4,
  profileImage: "",
}

const initialMockPortfolios: MockPortfolio[] = [
  {
    portfolioId: 1,
    title: "AI 프로젝트 모음",
    slug: "ai-projects",
    description: "AI와 데이터 기반 실험을 정리한 학술 포트폴리오입니다.",
    thumbnailUrl:
      "https://images.unsplash.com/photo-1677442136019-21780ecad995?q=80&w=1200&auto=format&fit=crop",
    isPublic: true,
    projectIds: [2, 4],
    createdAt: "2026-05-21T09:00:00+09:00",
    updatedAt: "2026-05-30T10:00:00+09:00",
  },
  {
    portfolioId: 2,
    title: "캠퍼스 디자인 아카이브",
    slug: "campus-design-archive",
    description: "공간, 브랜드, 사용자 경험을 다룬 프로젝트를 모았습니다.",
    thumbnailUrl:
      "https://images.unsplash.com/photo-1497366811353-6870744d04b2?q=80&w=1200&auto=format&fit=crop",
    isPublic: false,
    projectIds: [1, 3],
    createdAt: "2026-05-24T09:00:00+09:00",
    updatedAt: "2026-05-28T15:30:00+09:00",
  },
]

const mockStoreGlobalKey = "__CAMPUSPOLIO_MOCK_STORE__"

/**
 * 같은 프로세스의 SSR 렌더링과 Server Action이 동일한 Mock 세션·프로필·포트폴리오 상태를 공유하도록 전역 저장소를 반환한다.
 * @returns 프로세스 공유 Mock 저장소
 */
function getMockStore(): MockRuntimeStore {
  const globalHolder = globalThis as typeof globalThis & {
    [mockStoreGlobalKey]?: MockRuntimeStore
  }

  if (!globalHolder[mockStoreGlobalKey]) {
    globalHolder[mockStoreGlobalKey] = {
      issuedSessions: new Map<string, MockIssuedSession>(),
      loggedOutTokens: new Set<string>(),
      nextPortfolioId: 3,
      nextSessionId: 1,
      portfolios: initialMockPortfolios.map((item) => ({
        ...item,
        projectIds: [...item.projectIds],
      })),
      profile: { ...initialMockProfile },
      verifiedUserIds: new Set<number>(),
    }
  }

  return globalHolder[mockStoreGlobalKey]
}

/**
 * 실제 백엔드 오류와 동일한 형태의 ApiError를 발생시킨다.
 * @param status HTTP 상태 코드
 * @param code 백엔드 오류 코드 문자열
 * @param message 사용자 안내 메시지
 */
function throwMockApiError(
  status: number,
  code: string,
  message: string
): never {
  throw new ApiError(
    message,
    status,
    {
      code,
      message,
      success: false,
    },
    code
  )
}

/**
 * 상위 `entities/project` 계층이 등록한 프로젝트 전용 Mock 처리기를 반환하고, 미등록 시 명시적 오류를 던진다.
 * @returns 등록된 프로젝트 전용 Mock 처리기
 */
function requireRegisteredMockProjectService(): MockProjectService {
  const service = getMockProjectService()

  if (!service) {
    throwMockApiError(
      500,
      "MOCK_PROJECT_SERVICE_NOT_REGISTERED",
      "프로젝트 Mock 처리기를 사용하려면 @/entities/project 모듈이 먼저 로드되어야 합니다."
    )
  }

  return service
}

/**
 * 값이 일반 객체 형태인지 확인한다.
 * @param value 검사할 값
 * @returns 일반 객체 여부
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

/**
 * 사용자 ID별 기본 계정 정보와 대학 이메일 인증 완료 여부를 조합해 세션 사용자 정보를 반환한다.
 * @param userId 조회할 Mock 사용자 ID
 * @param forceVerified 테스트 픽스처 토큰이 인증 완료를 강제하는지 여부
 * @returns 최신 인증 상태가 반영된 사용자 객체
 */
function resolveMockUserById(
  userId: number,
  forceVerified = false
): MockSessionActor {
  const store = getMockStore()

  if (userId === 2) {
    return {
      email: "other@syu.ac.kr",
      id: 2,
      universityVerified: forceVerified || store.verifiedUserIds.has(2),
    }
  }

  if (userId === 101) {
    return {
      email: "member@syu.ac.kr",
      id: 101,
      universityVerified: true,
    }
  }

  const baseUser = mockUsers[mockConfig.authState]
  return {
    ...baseUser,
    universityVerified:
      forceVerified ||
      baseUser.universityVerified ||
      store.verifiedUserIds.has(baseUser.id),
  }
}

/**
 * 요청 헤더 또는 브라우저 쿠키에서 `accessToken` 토큰 값만 추출한다.
 * @param headers 요청에 전달된 fetch headers
 * @returns 추출된 토큰 값 또는 undefined
 */
function extractMockAccessTokenValue(headers?: HeadersInit): string | undefined {
  const normalizedHeaders = headers ? new Headers(headers) : undefined
  const explicitCookie = normalizedHeaders?.get("cookie")
  const fallbackDocumentCookie =
    explicitCookie === null || explicitCookie === undefined
      ? typeof document !== "undefined"
        ? document.cookie
        : undefined
      : explicitCookie
  const accessTokenPair = extractAccessTokenCookiePair(fallbackDocumentCookie)

  return accessTokenPair?.slice("accessToken=".length)
}

/**
 * 로그인 또는 토큰 회전 시점마다 다른 세션과 충돌하지 않는 고유한 Mock 세션 토큰을 발급해 저장소에 연결한다.
 * @param userId 로그인한 Mock 사용자 ID
 * @param forceVerified 픽스처 또는 이전 세션에서 강제 적용된 대학 인증 상태 보존 여부
 * @returns 새로 발급된 고유 accessToken 문자열
 */
function issueUniqueMockSessionToken(
  userId: number,
  forceVerified = false
): string {
  const store = getMockStore()
  const sequence = store.nextSessionId
  store.nextSessionId += 1
  const randomSuffix =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  const token = `mock-sess-${sequence}-${randomSuffix}`

  store.issuedSessions.set(token, {
    forceVerified,
    userId,
  })
  return token
}

/**
 * 요청 헤더 또는 브라우저 쿠키의 `accessToken`을 기준으로 세션별 Mock 사용자를 판정한다.
 * 쿠키가 없거나 폐기된 토큰이거나 알 수 없는 토큰이면 비로그인(`null`)으로 판정한다.
 * @param headers 요청에 전달된 fetch headers
 * @returns 로그인된 Mock 사용자 또는 비로그인 null
 */
function resolveMockActor(headers?: HeadersInit): MockSessionActor | null {
  const store = getMockStore()
  const tokenValue = extractMockAccessTokenValue(headers)

  if (
    !tokenValue ||
    tokenValue === "mock-anonymous" ||
    store.loggedOutTokens.has(tokenValue)
  ) {
    return null
  }

  const issuedSession = store.issuedSessions.get(tokenValue)
  if (issuedSession !== undefined) {
    return resolveMockUserById(
      issuedSession.userId,
      issuedSession.forceVerified
    )
  }

  if (tokenValue === "mock-other") {
    return resolveMockUserById(2, true)
  }

  if (tokenValue === "mock-other-unverified") {
    return resolveMockUserById(2, false)
  }

  if (tokenValue === "mock-member") {
    return resolveMockUserById(101, true)
  }

  if (tokenValue === "mock-unverified") {
    return resolveMockUserById(1, false)
  }

  if (tokenValue === "mock-verified") {
    return resolveMockUserById(1, true)
  }

  if (tokenValue === "mock-session") {
    return resolveMockUserById(1, false)
  }

  return null
}

/**
 * 보호 동작에서 로그인 사용자를 확인하고 비로그인이면 401 오류를 던진다.
 * 만료 시뮬레이션 토큰(`mock-expired`)은 `ACCESS_TOKEN_EXPIRED`로 응답한다.
 * @param headers 요청 headers
 * @returns 로그인된 Mock 사용자
 */
function requireMockActor(headers?: HeadersInit): MockSessionActor {
  if (extractMockAccessTokenValue(headers) === "mock-expired") {
    throwMockApiError(
      401,
      authErrorCodes.accessTokenExpired,
      "액세스 토큰이 만료되었습니다."
    )
  }

  const actor = resolveMockActor(headers)

  if (!actor) {
    throwMockApiError(401, authErrorCodes.unauthorized, "로그인이 필요합니다.")
  }

  return actor
}

/**
 * API path와 query를 mock 처리용 URL 객체로 변환한다.
 * @param path 요청 API path
 * @returns query를 포함한 mock URL 객체
 */
function createMockUrl(path: `/${string}`) {
  return new URL(path, "https://campus-polio.local")
}

/**
 * 숫자 query 값을 안전하게 파싱한다.
 * @param value query string 값
 * @param fallback 파싱 실패 시 사용할 값
 * @returns 0 이상 숫자 query 값
 */
function getNonNegativeQueryNumber(value: string | null, fallback: number) {
  const parsed = Number(value)

  if (!Number.isFinite(parsed) || parsed < 0) {
    return fallback
  }

  return Math.floor(parsed)
}

/**
 * 이메일이 mock 인증에서 허용하는 대학 이메일인지 확인한다.
 * @param email 검사할 이메일
 * @returns .ac.kr 이메일 여부
 */
function isMockAcademicEmail(email: string) {
  return /^[^\s@]+@[^\s@]+\.ac\.kr$/i.test(email.trim())
}

/**
 * mock 이메일 인증 payload에서 이메일을 추출한다.
 * @param body API 요청 body
 * @returns 요청 이메일
 */
function getMockEmailFromBody(body: unknown) {
  const payload = isRecord(body) ? body : {}

  return typeof payload.email === "string" ? payload.email.trim() : ""
}

/**
 * 로그인된 본인 세션을 확인한 뒤 이메일 인증 대상 사용자 ID와 기존 인증 완료 여부를 판별한다.
 * 무쿠키·폐기 세션은 401로 차단하고 타인 userId 요청은 403으로 거절한다.
 * @param url 이메일 인증 요청 URL
 * @param body 이메일 인증 요청 body
 * @param headers 요청 headers
 * @returns 검증 실패 응답 또는 확인된 본인 사용자 ID
 */
function resolveMockEmailTargetUser(
  url: URL,
  body: unknown,
  headers?: HeadersInit
):
  | { error: { success: false; message: string } }
  | { targetUserId: number } {
  const actor = requireMockActor(headers)
  const rawQueryUserId = url.searchParams.get("userId")
  const queryUserId =
    rawQueryUserId !== null && /^\d+$/.test(rawQueryUserId.trim())
      ? Number(rawQueryUserId)
      : undefined
  const bodyUserId =
    isRecord(body) &&
    typeof body.userId === "number" &&
    Number.isSafeInteger(body.userId) &&
    body.userId > 0
      ? body.userId
      : undefined
  const requestedUserId = queryUserId ?? bodyUserId

  if (requestedUserId !== undefined && actor.id !== requestedUserId) {
    throwMockApiError(
      403,
      "FORBIDDEN",
      "본인 계정의 이메일 인증만 요청할 수 있습니다."
    )
  }

  const email = getMockEmailFromBody(body)

  if (!email || !isMockAcademicEmail(email)) {
    return {
      error: {
        message: ".ac.kr로 끝나는 학교 이메일을 입력해주세요.",
        success: false,
      },
    }
  }

  if (actor.universityVerified) {
    return {
      error: {
        message: "이미 학교 이메일 인증이 완료되었습니다.",
        success: false,
      },
    }
  }

  return { targetUserId: actor.id }
}

/**
 * mock 포트폴리오 목록을 page, size, isPublic query 기준으로 잘라 반환한다.
 * @param url 포트폴리오 목록 요청 URL
 * @returns mock 포트폴리오 목록 페이지
 */
function getMockPortfoliosPage(url: URL): MockPortfoliosPage {
  const store = getMockStore()
  const page = getNonNegativeQueryNumber(url.searchParams.get("page"), 0)
  const size = getNonNegativeQueryNumber(url.searchParams.get("size"), 8)
  const isPublic = url.searchParams.get("isPublic")
  const filteredPortfolios =
    isPublic === null
      ? store.portfolios
      : store.portfolios.filter(
          (portfolio) => portfolio.isPublic === (isPublic === "true")
        )
  const startIndex = page * size
  const content = filteredPortfolios
    .slice(startIndex, startIndex + size)
    .map((portfolio) => ({
      createdAt: portfolio.createdAt,
      description: portfolio.description,
      isPublic: portfolio.isPublic,
      portfolioId: portfolio.portfolioId,
      projectCount: portfolio.projectIds.length,
      slug: portfolio.slug,
      thumbnailUrl: portfolio.thumbnailUrl,
      title: portfolio.title,
      updatedAt: portfolio.updatedAt,
    }))

  return {
    content,
    page,
    size,
    totalElements: filteredPortfolios.length,
    totalPages: size === 0 ? 0 : Math.ceil(filteredPortfolios.length / size),
  }
}

/**
 * slug와 일치하는 mock 포트폴리오를 찾는다.
 * @param slug 조회할 포트폴리오 slug
 * @returns mock 포트폴리오 또는 undefined
 */
function findMockPortfolioBySlug(slug: string) {
  return getMockStore().portfolios.find((portfolio) => portfolio.slug === slug)
}

/**
 * ID와 일치하는 mock 포트폴리오를 찾는다.
 * @param portfolioId 조회할 포트폴리오 ID
 * @returns mock 포트폴리오 또는 undefined
 */
function findMockPortfolioById(portfolioId: number) {
  return getMockStore().portfolios.find(
    (portfolio) => portfolio.portfolioId === portfolioId
  )
}

/**
 * 제목을 mock 포트폴리오 slug 기본값으로 변환한다.
 * @param title 포트폴리오 제목
 * @returns URL에 사용할 slug
 */
function createMockPortfolioSlugBase(title: string) {
  const normalizedSlug = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9가-힣]+/g, "-")
    .replace(/^-+|-+$/g, "")

  return normalizedSlug || "portfolio"
}

/**
 * 기존 mock 포트폴리오와 중복되지 않는 slug를 만든다.
 * @param title 포트폴리오 제목
 * @returns 고유 slug
 */
function createUniqueMockPortfolioSlug(title: string) {
  const baseSlug = createMockPortfolioSlugBase(title)
  let slug = baseSlug
  let suffix = 1

  while (findMockPortfolioBySlug(slug)) {
    slug = `${baseSlug}-${suffix}`
    suffix += 1
  }

  return slug
}

/**
 * API 경로에서 포트폴리오 ID를 추출한다.
 * @param url mock URL 객체
 * @returns 포트폴리오 ID. 없으면 undefined
 */
function getPortfolioIdFromUrl(url: URL) {
  const match = url.pathname.match(/^\/api\/portfolios\/(\d+)(?:\/|$)/)

  if (!match) {
    return undefined
  }

  return Number(match[1])
}

/**
 * mock 포트폴리오 상세 응답을 만든다.
 * 공개 포트폴리오는 공개 발행(`PUBLISHED` + `isPublic`) 상태인 프로젝트 요약만 포함한다.
 * @param portfolio 상세로 변환할 mock 포트폴리오
 * @returns 포트폴리오 상세 응답
 */
function getMockPortfolioDetail(portfolio: MockPortfolio) {
  const projectService = getMockProjectService()
  const visibleSummaries = portfolio.projectIds
    .map((projectId) => projectService?.findProjectSummary(projectId))
    .filter((summary): summary is NonNullable<typeof summary> => {
      if (!summary) {
        return false
      }

      if (portfolio.isPublic && !summary.isPubliclyPublished) {
        return false
      }

      return true
    })

  return {
    description: portfolio.description,
    isPublic: portfolio.isPublic,
    portfolioId: portfolio.portfolioId,
    projects: visibleSummaries.map((summary, index) => ({
      description: summary.description,
      displayOrder: index,
      projectId: summary.projectId,
      thumbnailUrl: summary.thumbnailUrl,
      title: summary.title,
    })),
    slug: portfolio.slug,
    thumbnailUrl: portfolio.thumbnailUrl,
    title: portfolio.title,
  }
}

/**
 * mock 포트폴리오 생성 요청을 처리한다.
 * 무쿠키 또는 폐기된 세션은 기본 계정으로 대체하지 않고 기존 실패 wrapper로 거절한다.
 * @param body 생성 요청 body
 * @param headers 요청 headers
 * @returns 생성 결과 응답
 */
function createMockPortfolio(body: unknown, headers?: HeadersInit) {
  const payload = isRecord(body) ? body : {}
  const title = typeof payload.title === "string" ? payload.title.trim() : ""
  const actor = resolveMockActor(headers)

  if (!actor) {
    return {
      message: "로그인이 필요합니다.",
      success: false,
    }
  }

  if (!actor.universityVerified) {
    return {
      message: "대학 인증이 필요합니다.",
      success: false,
    }
  }

  if (!title) {
    return {
      message: "포트폴리오 제목을 입력해주세요.",
      success: false,
    }
  }

  if (title.length > 100) {
    return {
      message: "포트폴리오 제목은 100자 이하로 입력해주세요.",
      success: false,
    }
  }

  const store = getMockStore()
  const now = new Date().toISOString()
  const portfolio: MockPortfolio = {
    createdAt: now,
    description: "",
    isPublic: false,
    portfolioId: store.nextPortfolioId,
    projectIds: [],
    slug: createUniqueMockPortfolioSlug(title),
    thumbnailUrl: null,
    title,
    updatedAt: now,
  }

  store.nextPortfolioId += 1
  store.portfolios.unshift(portfolio)

  return {
    data: {
      portfolioId: portfolio.portfolioId,
      slug: portfolio.slug,
    },
    success: true,
  }
}

/**
 * mock 포트폴리오 기본 정보 수정 요청을 처리한다.
 * @param portfolio 수정할 mock 포트폴리오
 * @param body 수정 요청 body
 * @returns 수정 결과 응답
 */
function updateMockPortfolio(portfolio: MockPortfolio, body: unknown) {
  const payload = isRecord(body) ? body : {}
  const title =
    typeof payload.title === "string" && payload.title.trim()
      ? payload.title.trim()
      : portfolio.title
  const description =
    typeof payload.description === "string"
      ? payload.description.trim()
      : portfolio.description
  const thumbnailUrl =
    typeof payload.thumbnailUrl === "string" || payload.thumbnailUrl === null
      ? payload.thumbnailUrl
      : portfolio.thumbnailUrl

  if (title.length > 100) {
    return {
      message: "포트폴리오 제목은 100자 이하로 입력해주세요.",
      success: false,
    }
  }

  if (description.length > 500) {
    return {
      message: "포트폴리오 설명은 500자 이하로 입력해주세요.",
      success: false,
    }
  }

  portfolio.title = title
  portfolio.description = description
  portfolio.thumbnailUrl = thumbnailUrl
  portfolio.updatedAt = new Date().toISOString()

  return {
    data: {
      message: "포트폴리오 수정 완료",
      portfolioId: portfolio.portfolioId,
      updatedAt: portfolio.updatedAt,
    },
    success: true,
  }
}

/**
 * mock 포트폴리오 프로젝트 연결 요청을 처리한다.
 * @param portfolio 수정할 mock 포트폴리오
 * @param body 프로젝트 추가/제거 요청 body
 * @returns 프로젝트 연결 수정 결과
 */
function updateMockPortfolioProjects(portfolio: MockPortfolio, body: unknown) {
  const projectService = requireRegisteredMockProjectService()
  const payload = isRecord(body) ? body : {}
  const add = Array.isArray(payload.add)
    ? payload.add.filter(
        (projectId): projectId is number =>
          Number.isSafeInteger(projectId) && projectId > 0
      )
    : []
  const remove = Array.isArray(payload.remove)
    ? payload.remove.filter(
        (projectId): projectId is number =>
          Number.isSafeInteger(projectId) && projectId > 0
      )
    : []
  const missingProjectId = add.find(
    (projectId) => !projectService.findProjectSummary(projectId)
  )

  if (missingProjectId) {
    return {
      message: "존재하지 않는 프로젝트가 포함되어 있습니다.",
      success: false,
    }
  }

  const nextProjectIds = portfolio.projectIds.filter(
    (projectId) => !remove.includes(projectId)
  )

  add.forEach((projectId) => {
    if (!nextProjectIds.includes(projectId)) {
      nextProjectIds.push(projectId)
    }
  })

  if (nextProjectIds.length > 50) {
    return {
      message: "포트폴리오에는 최대 50개 프로젝트만 추가할 수 있습니다.",
      success: false,
    }
  }

  portfolio.projectIds = nextProjectIds
  portfolio.updatedAt = new Date().toISOString()

  return {
    data: {
      message: "포트폴리오 프로젝트 수정 완료",
    },
    success: true,
  }
}

/**
 * mock 포트폴리오 프로젝트 순서 변경 요청을 처리한다.
 * @param portfolio 수정할 mock 포트폴리오
 * @param body 순서 변경 요청 body
 * @returns 순서 변경 결과
 */
function updateMockPortfolioOrder(portfolio: MockPortfolio, body: unknown) {
  const payload = isRecord(body) ? body : {}
  const projectOrder = Array.isArray(payload.projectOrder)
    ? payload.projectOrder.filter(
        (projectId): projectId is number =>
          Number.isSafeInteger(projectId) && projectId > 0
      )
    : []
  const currentIds = [...portfolio.projectIds].sort((a, b) => a - b)
  const requestedIds = [...projectOrder].sort((a, b) => a - b)
  const hasSameIds =
    currentIds.length === requestedIds.length &&
    currentIds.every((projectId, index) => projectId === requestedIds[index])

  if (!hasSameIds) {
    return {
      message: "현재 포트폴리오 프로젝트와 동일한 ID 순서를 전달해주세요.",
      success: false,
    }
  }

  portfolio.projectIds = projectOrder
  portfolio.updatedAt = new Date().toISOString()

  return {
    data: {
      message: "프로젝트 순서 변경 완료",
    },
    success: true,
  }
}

/**
 * mock 포트폴리오 공개 상태 변경 요청을 처리한다.
 * @param portfolio 수정할 mock 포트폴리오
 * @param body 공개 상태 요청 body
 * @returns 공개 상태 변경 결과
 */
function updateMockPortfolioVisibility(portfolio: MockPortfolio, body: unknown) {
  const projectService = requireRegisteredMockProjectService()
  const payload = isRecord(body) ? body : {}
  const isPublic =
    typeof payload.isPublic === "boolean" ? payload.isPublic : portfolio.isPublic

  if (isPublic) {
    const hasPublishedProject = portfolio.projectIds.some(
      (projectId) =>
        projectService.findProjectSummary(projectId)?.isPubliclyPublished ===
        true
    )

    if (!hasPublishedProject) {
      return {
        message: "공개 포트폴리오는 공개 프로젝트를 1개 이상 포함해야 합니다.",
        success: false,
      }
    }
  }

  portfolio.isPublic = isPublic
  portfolio.updatedAt = new Date().toISOString()

  return {
    data: {
      isPublic: portfolio.isPublic,
      message: "포트폴리오 공개 상태 변경 완료",
      portfolioId: portfolio.portfolioId,
    },
    success: true,
  }
}

/**
 * mock 프로필 생성 요청을 처리하고 저장된 프로필을 갱신한다.
 * @param body 프로필 생성 요청 body
 * @returns 생성 결과
 */
function createMockProfile(body: unknown) {
  const store = getMockStore()
  const payload = isRecord(body) ? body : {}
  const nickname =
    typeof payload.nickname === "string" ? payload.nickname.trim() : ""
  const bio = typeof payload.bio === "string" ? payload.bio.trim() : ""

  if (!nickname) {
    return {
      message: "닉네임을 입력해주세요.",
      success: false,
    }
  }

  store.profile = {
    bio,
    grade: null,
    major: "",
    name: "",
    nickname,
    profileId: 1,
    profileImage: "",
    userId: 1,
  }

  return {
    data: {
      message: "프로필 생성 완료",
      profileId: store.profile.profileId,
    },
    success: true,
  }
}

/**
 * mock 프로필 수정 요청을 처리하고 저장된 프로필을 갱신한다.
 * @param body 프로필 수정 요청 body
 * @returns 수정 결과
 */
function updateMockProfile(body: unknown) {
  const store = getMockStore()
  const payload = isRecord(body) ? body : {}
  const currentProfile =
    store.profile ??
    ({
      bio: "",
      grade: null,
      major: "",
      name: "",
      nickname: "길동이",
      profileId: 1,
      profileImage: "",
      userId: 1,
    } satisfies MockProfile)

  store.profile = {
    ...currentProfile,
    bio: typeof payload.bio === "string" ? payload.bio : currentProfile.bio,
    grade:
      typeof payload.grade === "number" || payload.grade === null
        ? payload.grade
        : currentProfile.grade,
    major:
      typeof payload.major === "string" ? payload.major : currentProfile.major,
    name: typeof payload.name === "string" ? payload.name : currentProfile.name,
    nickname:
      typeof payload.nickname === "string"
        ? payload.nickname
        : currentProfile.nickname,
    profileImage:
      typeof payload.profileImage === "string"
        ? payload.profileImage
        : currentProfile.profileImage,
  }

  return {
    data: {
      message: "프로필 수정 완료",
      updatedAt: new Date().toISOString(),
      userId: store.profile.userId,
    },
    success: true,
  }
}

/**
 * mock 모드에서 API 응답과 함께 로그인·로그아웃 세션 쿠키 변경 지시를 반환한다.
 * 로그인 시점마다 고유한 세션 토큰을 발급하고, 로그아웃 시 해당 토큰만 영구 폐기한다.
 * @param path 요청 API path
 * @param method 요청 HTTP method
 * @param body 요청 body
 * @param headers 요청 headers
 * @returns 처리된 Mock 응답 및 세션 쿠키 변경 메타 정보. mock 대상이 아니면 undefined
 */
export function resolveMockApiExecution<TData>(
  path: `/${string}`,
  method = "GET",
  body?: unknown,
  headers?: HeadersInit
): MockApiExecution<TData> | undefined {
  if (!mockConfig.useMockApi) {
    return undefined
  }

  const store = getMockStore()
  const normalizedMethod = method.toUpperCase()
  const url = createMockUrl(path)

  if (url.pathname === authApiPaths.login && normalizedMethod === "POST") {
    const incomingToken = extractMockAccessTokenValue(headers)
    const loginUserId =
      incomingToken === "mock-other" || incomingToken === "mock-other-unverified"
        ? 2
        : incomingToken === "mock-member"
          ? 101
          : 1
    const forceVerified =
      incomingToken === "mock-other" ||
      incomingToken === "mock-verified" ||
      incomingToken === "mock-member"
    const issuedAccessToken = issueUniqueMockSessionToken(
      loginUserId,
      forceVerified
    )
    const loggedInUser = resolveMockUserById(loginUserId, forceVerified)

    return {
      issuedAccessToken,
      response: {
        data: loggedInUser as TData,
        success: true,
      },
    }
  }

  if (url.pathname === authApiPaths.refresh && normalizedMethod === "POST") {
    const incomingToken = extractMockAccessTokenValue(headers)
    const actor =
      incomingToken === "mock-expired"
        ? resolveMockUserById(1)
        : resolveMockActor(headers)

    if (!actor) {
      throwMockApiError(
        401,
        authErrorCodes.authRequired,
        "로그인이 만료되었습니다."
      )
    }

    if (incomingToken && store.issuedSessions.has(incomingToken)) {
      store.loggedOutTokens.add(incomingToken)
      store.issuedSessions.delete(incomingToken)
    }

    const issuedAccessToken = issueUniqueMockSessionToken(
      actor.id,
      actor.universityVerified
    )

    return {
      issuedAccessToken,
      response: {
        data: actor as TData,
        success: true,
      },
    }
  }

  if (url.pathname === authApiPaths.logout && normalizedMethod === "POST") {
    const tokenValue = extractMockAccessTokenValue(headers)

    if (tokenValue) {
      store.loggedOutTokens.add(tokenValue)
      store.issuedSessions.delete(tokenValue)
    }

    return {
      clearAccessToken: true,
      response: {
        message: "로그아웃 완료",
        success: true,
      },
    }
  }

  const response = resolveNonSessionMockApiResponse<TData>(
    path,
    method,
    body,
    headers
  )

  return response ? { response } : undefined
}

/**
 * mock 모드에서 처리 가능한 API 경로면 응답 payload만 반환한다.
 * @param path 요청 API path
 * @param method 요청 HTTP method
 * @param body 요청 body
 * @param headers 요청 headers
 * @returns 처리 가능한 mock API 응답. mock 대상이 아니면 undefined
 */
export function resolveMockApiResponse<TData>(
  path: `/${string}`,
  method = "GET",
  body?: unknown,
  headers?: HeadersInit
): ApiResponse<TData> | undefined {
  return resolveMockApiExecution<TData>(path, method, body, headers)?.response
}

/**
 * 요청 경로가 프로젝트 도메인 Mock 처리 대상인지 확인한다.
 * @param pathname 요청 URL pathname
 * @returns 프로젝트 도메인 경로 여부
 */
function isProjectDomainPathname(pathname: string): boolean {
  return (
    pathname === "/api/home" ||
    pathname === "/api/users/me/projects" ||
    pathname === "/api/projects" ||
    pathname.startsWith("/api/projects/")
  )
}

/**
 * 로그인·로그아웃 외의 일반 Mock API 경로를 처리하거나 등록된 프로젝트 도메인 처리기로 전달한다.
 * @param path 요청 API path
 * @param method 요청 HTTP method
 * @param body 요청 body
 * @param headers 요청 headers
 * @returns 처리된 Mock 응답 또는 미처리 시 undefined
 */
function resolveNonSessionMockApiResponse<TData>(
  path: `/${string}`,
  method = "GET",
  body?: unknown,
  headers?: HeadersInit
): ApiResponse<TData> | undefined {
  const store = getMockStore()
  const normalizedMethod = method.toUpperCase()
  const url = createMockUrl(path)

  if (url.pathname === authApiPaths.me && normalizedMethod === "GET") {
    const actor = requireMockActor(headers)

    return {
      data: actor as TData,
      success: true,
    }
  }

  if (
    url.pathname === authApiPaths.sendEmailCode &&
    normalizedMethod === "POST"
  ) {
    const resolved = resolveMockEmailTargetUser(url, body, headers)

    if ("error" in resolved) {
      return resolved.error as ApiResponse<TData>
    }

    return {
      data: {
        message: "인증번호가 발송되었습니다. mock 인증번호는 123456입니다.",
      } as TData,
      success: true,
    }
  }

  if (
    url.pathname === authApiPaths.resendEmailCode &&
    normalizedMethod === "POST"
  ) {
    const resolved = resolveMockEmailTargetUser(url, body, headers)

    if ("error" in resolved) {
      return resolved.error as ApiResponse<TData>
    }

    return {
      data: {
        message: "인증번호를 다시 발송했습니다. mock 인증번호는 123456입니다.",
      } as TData,
      success: true,
    }
  }

  if (
    url.pathname === authApiPaths.verifyEmailCode &&
    normalizedMethod === "POST"
  ) {
    const resolved = resolveMockEmailTargetUser(url, body, headers)
    const payload = isRecord(body) ? body : {}
    const code = typeof payload.code === "string" ? payload.code : ""

    if ("error" in resolved) {
      return resolved.error as ApiResponse<TData>
    }

    if (code !== "123456") {
      return {
        message: "인증번호가 일치하지 않습니다.",
        success: false,
      } as ApiResponse<TData>
    }

    store.verifiedUserIds.add(resolved.targetUserId)

    return {
      data: {
        message: "학교 이메일 인증이 완료되었습니다.",
      } as TData,
      success: true,
    }
  }

  if (isProjectDomainPathname(url.pathname)) {
    const projectService = requireRegisteredMockProjectService()
    return projectService.handleRequest({
      actor: resolveMockActor(headers),
      body,
      getOwnerDisplayName: () => store.profile?.name || "홍길동",
      method: normalizedMethod,
      requireActor: () => requireMockActor(headers),
      url,
    }) as ApiResponse<TData> | undefined
  }

  if (
    url.pathname === "/api/users/me/portfolios" &&
    normalizedMethod === "GET"
  ) {
    return {
      data: getMockPortfoliosPage(url) as TData,
      success: true,
    }
  }

  if (url.pathname === "/api/profile" && normalizedMethod === "GET") {
    if (!store.profile) {
      return {
        message: "프로필이 없습니다.",
        success: false,
      } as ApiResponse<TData>
    }

    return {
      data: store.profile as TData,
      success: true,
    }
  }

  if (url.pathname === "/api/profile" && normalizedMethod === "POST") {
    return createMockProfile(body) as ApiResponse<TData>
  }

  if (url.pathname === "/api/profile" && normalizedMethod === "PATCH") {
    return updateMockProfile(body) as ApiResponse<TData>
  }

  if (url.pathname === "/api/portfolios" && normalizedMethod === "POST") {
    return createMockPortfolio(body, headers) as ApiResponse<TData>
  }

  const portfolioId = getPortfolioIdFromUrl(url)
  const portfolio = portfolioId ? findMockPortfolioById(portfolioId) : undefined

  if (!portfolioId && /^\/api\/portfolios\/\d+(?:\/|$)/.test(url.pathname)) {
    return {
      message: "포트폴리오 ID가 올바르지 않습니다.",
      success: false,
    } as ApiResponse<TData>
  }

  if (
    portfolioId &&
    !portfolio &&
    /^\/api\/portfolios\/\d+(?:\/|$)/.test(url.pathname)
  ) {
    return {
      message: "포트폴리오가 없습니다.",
      success: false,
    } as ApiResponse<TData>
  }

  if (
    portfolio &&
    url.pathname === `/api/portfolios/${portfolioId}` &&
    normalizedMethod === "PATCH"
  ) {
    return updateMockPortfolio(portfolio, body) as ApiResponse<TData>
  }

  if (
    portfolio &&
    url.pathname === `/api/portfolios/${portfolioId}/projects` &&
    normalizedMethod === "PATCH"
  ) {
    return updateMockPortfolioProjects(portfolio, body) as ApiResponse<TData>
  }

  if (
    portfolio &&
    url.pathname === `/api/portfolios/${portfolioId}/order` &&
    normalizedMethod === "PATCH"
  ) {
    return updateMockPortfolioOrder(portfolio, body) as ApiResponse<TData>
  }

  if (
    portfolio &&
    url.pathname === `/api/portfolios/${portfolioId}/visibility` &&
    normalizedMethod === "PATCH"
  ) {
    return updateMockPortfolioVisibility(portfolio, body) as ApiResponse<TData>
  }

  const portfolioSlugMatch = /^\/api\/portfolios\/([^/]+)$/.exec(url.pathname)
  const portfolioSlug = portfolioSlugMatch
    ? decodeURIComponent(portfolioSlugMatch[1])
    : undefined

  if (portfolioSlug && normalizedMethod === "GET") {
    const matchedPortfolio = findMockPortfolioBySlug(portfolioSlug)

    if (!matchedPortfolio) {
      return {
        message: "포트폴리오가 없습니다.",
        success: false,
      } as ApiResponse<TData>
    }

    return {
      data: getMockPortfolioDetail(matchedPortfolio) as TData,
      success: true,
    }
  }

  return undefined
}
