import {
  ApiError,
  type ApiResponse,
  type MockPortfolioProjectSummary,
  type MockProjectRequestContext,
  type MockProjectService,
  type MockSessionActor,
} from "@/shared/api"

import type {
  HomeCategory,
  HomeData,
  HomeProject,
  MyProjectStatus,
  ProjectDetail,
  ProjectFile,
  ProjectReview,
  ProjectSearchApiPage,
  ProjectSearchItem,
} from "./types"
import {
  isProjectOwner,
  MAX_PROJECT_DESCRIPTION_LENGTH,
  MAX_PROJECT_FILE_SIZE_BYTES,
  MAX_PROJECT_SEARCH_PAGE,
  MAX_PROJECT_TITLE_LENGTH,
  validateProjectUploadImageFile,
  validateProjectWritePayload,
} from "./write-contract"

type MockProjectRole = "OWNER" | "MEMBER"

type StoredMockProject = {
  projectId: number
  title: string
  description: string
  content: string
  thumbnailUrl: string | null
  tags: string[]
  isPublic: boolean
  createdAt: string
  updatedAt: string
  status: MyProjectStatus
  ownerUserId: number
  memberUserIds: number[]
  role?: MockProjectRole
}

type StoredMockProjectsPage = {
  content: StoredMockProject[]
  page: number
  size: number
  totalElements: number
  totalPages: number
}

type UploadedFileLike = {
  name: string
  size: number
  type: string
}

type MockProjectRuntimeStore = {
  projects: StoredMockProject[]
  searchOnlyProjects: StoredMockProject[]
  projectFiles: Map<number, ProjectFile[]>
  nextProjectId: number
  nextFileId: number
}

const allowedMockFilePurposes = new Set([
  "CONTENT_IMAGE",
  "THUMBNAIL",
  "REVIEW_SOURCE",
])

const mockLikedProjectsByUserId: Record<number, ReadonlySet<number>> = {
  1: new Set([1, 6, 8]),
  2: new Set([3, 5, 10]),
  101: new Set([1, 4]),
}

const mockProjectAuthors = ["김민지", "박정우", "이다솜", "최하린"] as const

const initialMockProjects: StoredMockProject[] = [
  {
    projectId: 1,
    title: "미래 지능형 건축",
    description:
      "탄소 배출을 줄이는 모듈러 건축 시스템을 제안하는 학술 프로젝트입니다.",
    content:
      "# 미래 지능형 건축\n\n탄소 배출을 줄이는 모듈러 건축 시스템을 제안합니다.\n\n- 친환경 소재\n- 공기 단축\n- 재사용 가능한 구조",
    thumbnailUrl:
      "https://images.unsplash.com/photo-1497366754035-f200968a6e72?q=80&w=1200&auto=format&fit=crop",
    tags: ["AI", "ARCH"],
    isPublic: true,
    createdAt: "2026-05-20T09:00:00+09:00",
    updatedAt: "2026-05-29T10:00:00+09:00",
    status: "PUBLISHED",
    ownerUserId: 1,
    memberUserIds: [101, 201],
    role: "OWNER",
  },
  {
    projectId: 2,
    title: "언어 모델 최적화",
    description: "소형 언어 모델의 추론 비용을 줄이는 실험 기록입니다.",
    content:
      "# 언어 모델 최적화\n\n소형 언어 모델의 추론 비용을 줄이는 실험을 정리합니다.",
    thumbnailUrl:
      "https://images.unsplash.com/photo-1518770660439-4636190af475?q=80&w=1200&auto=format&fit=crop",
    tags: ["NLP", "ML"],
    isPublic: false,
    createdAt: "2026-05-18T11:00:00+09:00",
    updatedAt: "2026-05-28T09:30:00+09:00",
    status: "DRAFT",
    ownerUserId: 1,
    memberUserIds: [102, 202],
    role: "OWNER",
  },
  {
    projectId: 3,
    title: "바이오 데이터 가공",
    description: "바이오 실험 데이터를 시각화 가능한 형태로 정제합니다.",
    content:
      "# 바이오 데이터 가공\n\n바이오 실험 데이터를 시각화 가능한 형태로 정제합니다.",
    thumbnailUrl:
      "https://images.unsplash.com/photo-1559757148-5c350d0d3c56?q=80&w=1200&auto=format&fit=crop",
    tags: ["BIO", "DATA"],
    isPublic: true,
    createdAt: "2026-05-15T14:30:00+09:00",
    updatedAt: "2026-05-26T12:00:00+09:00",
    status: "PUBLISHED",
    ownerUserId: 301,
    memberUserIds: [1, 203],
    role: "MEMBER",
  },
  {
    projectId: 4,
    title: "스마트 시티 설계",
    description: "도시 인프라 데이터를 활용한 스마트 시티 설계안입니다.",
    content:
      "# 스마트 시티 설계\n\n도시 인프라 데이터를 활용한 스마트 시티 설계안입니다.",
    thumbnailUrl:
      "https://images.unsplash.com/photo-1518005020951-eccb494ad742?q=80&w=1200&auto=format&fit=crop",
    tags: ["URBAN", "IOT"],
    isPublic: true,
    createdAt: "2026-05-12T10:10:00+09:00",
    updatedAt: "2026-05-22T15:20:00+09:00",
    status: "PUBLISHED",
    ownerUserId: 1,
    memberUserIds: [104, 204],
    role: "OWNER",
  },
]

const initialMockSearchOnlyProjects: StoredMockProject[] = [
  {
    projectId: 5,
    title: "보이지 않는 것들의 기록",
    description: "사라진 학술 의례에 대한 역사적 문서화.",
    content:
      "# 보이지 않는 것들의 기록\n\n흩어진 문서와 구술 자료를 수집해 사라진 의례를 복원합니다.",
    thumbnailUrl: null,
    tags: ["인문학", "PDF", "아카이브 자료"],
    isPublic: true,
    createdAt: "2026-05-11T13:00:00+09:00",
    updatedAt: "2026-05-21T10:00:00+09:00",
    status: "PUBLISHED",
    ownerUserId: 505,
    memberUserIds: [605],
  },
  {
    projectId: 6,
    title: "도시 열섬을 줄이는 모듈형 파빌리온",
    description: "도시 미기후 데이터를 활용한 저에너지 공공 구조물 제안.",
    content:
      "# 모듈형 파빌리온\n\n도시 열섬 완화를 위한 재료와 배치 전략을 실험합니다.",
    thumbnailUrl:
      "https://images.unsplash.com/photo-1511818966892-d7d671e672a2?q=80&w=1200&auto=format&fit=crop",
    tags: ["건축학", "환경", "공학"],
    isPublic: true,
    createdAt: "2026-05-09T15:20:00+09:00",
    updatedAt: "2026-05-19T09:10:00+09:00",
    status: "PUBLISHED",
    ownerUserId: 506,
    memberUserIds: [606],
  },
  {
    projectId: 7,
    title: "작은 예배당의 빛 연구",
    description: "예배 공간의 시간대별 자연광 변화를 기록한 공간 연구.",
    content:
      "# 작은 예배당의 빛 연구\n\n빛과 동선, 침묵의 관계를 공간적으로 분석합니다.",
    thumbnailUrl:
      "https://images.unsplash.com/photo-1494564605686-2e931f77a8e2?q=80&w=1200&auto=format&fit=crop",
    tags: ["신학", "건축학", "공간"],
    isPublic: true,
    createdAt: "2026-05-07T08:40:00+09:00",
    updatedAt: "2026-05-18T14:00:00+09:00",
    status: "PUBLISHED",
    ownerUserId: 507,
    memberUserIds: [607],
  },
  {
    projectId: 8,
    title: "캠퍼스 길찾기 로봇 인터페이스",
    description:
      "저시력 학생을 위한 Voice UX 기반 캠퍼스 안내 인터페이스.",
    content:
      "# 캠퍼스 길찾기 로봇 인터페이스\n\n센서 데이터와 음성 UX를 결합한 안내 흐름을 설계합니다.",
    thumbnailUrl:
      "https://images.unsplash.com/photo-1485827404703-89b55fcc595e?q=80&w=1200&auto=format&fit=crop",
    tags: ["공학", "UX/UI", "접근성"],
    isPublic: true,
    createdAt: "2026-05-05T16:10:00+09:00",
    updatedAt: "2026-05-17T11:45:00+09:00",
    status: "PUBLISHED",
    ownerUserId: 508,
    memberUserIds: [608],
  },
  {
    projectId: 9,
    title: "문학 지도: 장소와 문장의 연결",
    description: "소설 속 장소를 캠퍼스 지도 위에 재배치하는 디지털 인문학 실험.",
    content:
      "# 문학 지도\n\n텍스트 속 장소와 실제 공간의 감각을 연결합니다.",
    thumbnailUrl:
      "https://images.unsplash.com/photo-1524995997946-a1c2e315a42f?q=80&w=1200&auto=format&fit=crop",
    tags: ["인문학", "디지털 아카이브", "지도"],
    isPublic: true,
    createdAt: "2026-05-03T12:30:00+09:00",
    updatedAt: "2026-05-16T17:30:00+09:00",
    status: "PUBLISHED",
    ownerUserId: 509,
    memberUserIds: [609],
  },
  {
    projectId: 10,
    title: "네오 서울 타이포그래피의 진화",
    description: "미래형 인터페이스에서의 한글 서체에 관한 타이포그래피 연구.",
    content:
      "# 네오 서울 타이포그래피\n\n도시 인터페이스와 한글 서체의 관계를 실험합니다.",
    thumbnailUrl:
      "https://images.unsplash.com/photo-1559028012-481c04fa702d?q=80&w=1200&auto=format&fit=crop",
    tags: ["시각 디자인", "타이포그래피", "디자인"],
    isPublic: true,
    createdAt: "2026-05-01T09:00:00+09:00",
    updatedAt: "2026-05-15T12:00:00+09:00",
    status: "PUBLISHED",
    ownerUserId: 510,
    memberUserIds: [610],
  },
  {
    projectId: 11,
    title: "타인 비공개 초안 프로젝트",
    description: "소유자와 팀원만 열람할 수 있는 비공개 초안입니다.",
    content: "# 비공개 초안\n\n외부 사용자에게는 404로 숨겨집니다.",
    thumbnailUrl: null,
    tags: ["DRAFT"],
    isPublic: false,
    createdAt: "2026-05-01T08:00:00+09:00",
    updatedAt: "2026-05-14T12:00:00+09:00",
    status: "DRAFT",
    ownerUserId: 511,
    memberUserIds: [611],
  },
  {
    projectId: 12,
    title: "팀원 참여 비공개 초안",
    description: "MEMBER는 열람만 가능하고 수정할 수 없는 초안입니다.",
    content: "# 팀원 초안\n\nMEMBER 열람 및 쓰기 차단 검증용 프로젝트입니다.",
    thumbnailUrl: null,
    tags: ["TEAM"],
    isPublic: false,
    createdAt: "2026-05-01T07:00:00+09:00",
    updatedAt: "2026-05-13T12:00:00+09:00",
    status: "DRAFT",
    ownerUserId: 512,
    memberUserIds: [1],
  },
]

const initialMockProjectFiles: Array<[number, ProjectFile[]]> = [
  [
    1,
    [
      {
        fileId: 1,
        originalName: "architecture-overview.png",
        fileUrl:
          "/storybook/project-fixture.svg?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=300&X-Amz-Signature=mock1",
        contentType: "image/png",
        fileSize: 245760,
      },
      {
        fileId: 2,
        originalName: "module-diagram.jpg",
        fileUrl:
          "/storybook/project-fixture.svg?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=300&X-Amz-Signature=mock2",
        contentType: "image/jpeg",
        fileSize: 184320,
      },
    ],
  ],
  [
    12,
    [
      {
        fileId: 12,
        originalName: "member-draft-image.png",
        fileUrl:
          "/storybook/project-fixture.svg?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=300&X-Amz-Signature=mock12",
        contentType: "image/png",
        fileSize: 98304,
      },
    ],
  ],
]

const mockProjectStoreGlobalKey = "__CAMPUSPOLIO_MOCK_PROJECT_STORE__"

/**
 * 같은 프로세스의 SSR과 Server Action이 공유하는 프로젝트 전용 Mock 저장소를 반환한다.
 * @returns 프로젝트 전용 Mock 메모리 저장소
 */
function getMockProjectStore(): MockProjectRuntimeStore {
  const globalHolder = globalThis as typeof globalThis & {
    [mockProjectStoreGlobalKey]?: MockProjectRuntimeStore
  }

  if (!globalHolder[mockProjectStoreGlobalKey]) {
    globalHolder[mockProjectStoreGlobalKey] = {
      nextFileId: 100,
      nextProjectId: 13,
      projectFiles: new Map(
        initialMockProjectFiles.map(([id, files]) => [
          id,
          files.map((file) => ({ ...file })),
        ])
      ),
      projects: initialMockProjects.map((item) => ({
        ...item,
        memberUserIds: [...item.memberUserIds],
        tags: [...item.tags],
      })),
      searchOnlyProjects: initialMockSearchOnlyProjects.map((item) => ({
        ...item,
        memberUserIds: [...item.memberUserIds],
        tags: [...item.tags],
      })),
    }
  }

  return globalHolder[mockProjectStoreGlobalKey]
}

/**
 * 값이 일반 객체인지 확인한다.
 * @param value 검사할 값
 * @returns 일반 객체 여부
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

/**
 * 실제 백엔드 오류와 동일한 형태의 ApiError를 발생시킨다.
 * @param status HTTP 상태 코드
 * @param code 백엔드 오류 코드
 * @param message 안내 메시지
 */
function throwProjectMockError(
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
 * 전체 프로젝트 Mock 카탈로그를 반환한다.
 * @returns 내 프로젝트와 공개 검색 전용 프로젝트 목록
 */
function getProjectCatalog(): StoredMockProject[] {
  const store = getMockProjectStore()
  return [...store.projects, ...store.searchOnlyProjects]
}

/**
 * 프로젝트 ID로 Mock 프로젝트를 조회한다.
 * @param projectId 조회할 프로젝트 ID
 * @returns 조회된 프로젝트 또는 undefined
 */
function findStoredProject(projectId: number): StoredMockProject | undefined {
  return getProjectCatalog().find((project) => project.projectId === projectId)
}

/**
 * 프로젝트의 참여자 배열을 생성해 entity 공통 `isProjectOwner` 규칙과 같은 구조를 만든다.
 * @param project 대상 Mock 프로젝트
 * @param ownerDisplayName 사용자 1 프로필 이름
 * @returns 상세 응답용 참여자 배열
 */
function buildProjectMembers(
  project: StoredMockProject,
  ownerDisplayName: string
) {
  const ownerName =
    project.ownerUserId === 1
      ? ownerDisplayName
      : mockProjectAuthors[(project.projectId - 1) % mockProjectAuthors.length]
  const memberNames = ["박지훈", "이은서", "정유진"]

  return [
    {
      name: ownerName,
      role: "OWNER" as const,
      userId: project.ownerUserId,
    },
    ...project.memberUserIds.map((memberUserId, index) => ({
      name:
        memberUserId === 1
          ? ownerDisplayName
          : memberNames[index % memberNames.length],
      role: "MEMBER" as const,
      userId: memberUserId,
    })),
  ]
}

/**
 * entity의 `isProjectOwner` 규칙으로 요청자가 해당 프로젝트의 OWNER인지 확인한다.
 * @param project 검사할 프로젝트
 * @param actor 현재 로그인 사용자
 * @returns OWNER 여부
 */
function isStoredProjectOwner(
  project: StoredMockProject,
  actor: MockSessionActor | null
): boolean {
  return isProjectOwner(
    {
      users: [{ role: "OWNER", userId: project.ownerUserId }],
    },
    actor?.id
  )
}

/**
 * 공개 상태와 참여자 역할(OWNER/MEMBER)에 따라 열람 허용 여부를 판정한다.
 * @param project 조회 대상 프로젝트
 * @param actor 현재 로그인 사용자 또는 null
 * @returns 열람 허용 여부
 */
function canReadStoredProject(
  project: StoredMockProject,
  actor: MockSessionActor | null
): boolean {
  if (project.status === "PUBLISHED" && project.isPublic) {
    return true
  }

  if (!actor) {
    return false
  }

  return (
    isStoredProjectOwner(project, actor) ||
    project.memberUserIds.includes(actor.id)
  )
}

/**
 * 공개 검색의 `page`/`size` query를 `int32` 상한을 포함한 계약 범위로 검증한다.
 * @param url 검색 요청 URL
 * @returns 검증된 page와 size
 */
function validateSearchPagination(url: URL) {
  const rawPage = url.searchParams.get("page")
  const rawSize = url.searchParams.get("size")
  let page = 0
  let size = 9

  if (rawPage !== null) {
    if (!/^-?\d+$/.test(rawPage.trim())) {
      throwProjectMockError(
        400,
        "INVALID_PAGE_REQUEST",
        "페이지 번호 형식이 올바르지 않습니다."
      )
    }

    page = Number(rawPage)

    if (
      !Number.isSafeInteger(page) ||
      page < 0 ||
      page > MAX_PROJECT_SEARCH_PAGE
    ) {
      throwProjectMockError(
        400,
        "INVALID_PAGE_REQUEST",
        "페이지 번호 범위가 올바르지 않습니다."
      )
    }
  }

  if (rawSize !== null) {
    if (!/^-?\d+$/.test(rawSize.trim())) {
      throwProjectMockError(
        400,
        "INVALID_PAGE_REQUEST",
        "페이지 크기 형식이 올바르지 않습니다."
      )
    }

    size = Number(rawSize)

    if (!Number.isSafeInteger(size) || size < 1 || size > 50) {
      throwProjectMockError(
        400,
        "INVALID_PAGE_REQUEST",
        "페이지 크기는 1에서 50 사이여야 합니다."
      )
    }
  }

  return { page, size }
}

/**
 * 프로젝트를 공개 검색 응답 항목으로 변환한다.
 * @param project 변환할 프로젝트
 * @param actor 현재 로그인 사용자 또는 null
 * @param ownerDisplayName 사용자 1 프로필 이름
 * @returns 공개 검색 항목
 */
function toSearchItem(
  project: StoredMockProject,
  actor: MockSessionActor | null,
  ownerDisplayName: string
): ProjectSearchItem {
  const ownerName =
    project.ownerUserId === 1
      ? ownerDisplayName
      : mockProjectAuthors[(project.projectId - 1) % mockProjectAuthors.length]

  return {
    description: project.description,
    isLiked: actor
      ? (mockLikedProjectsByUserId[actor.id]?.has(project.projectId) ?? false)
      : false,
    likeCount: 60 + project.projectId * 37,
    projectId: project.projectId,
    tags: project.tags,
    thumbnailUrl: project.thumbnailUrl,
    title: project.title,
    users: [
      {
        name: ownerName,
        role: "OWNER",
        userId: project.ownerUserId,
      },
    ],
    viewCount: 300 + project.projectId * 211,
  }
}

/**
 * 프로젝트 상세 응답 객체를 생성한다.
 * @param project 변환할 프로젝트
 * @param actor 현재 로그인 사용자 또는 null
 * @param ownerDisplayName 사용자 1 프로필 이름
 * @returns 프로젝트 상세 데이터
 */
function toProjectDetail(
  project: StoredMockProject,
  actor: MockSessionActor | null,
  ownerDisplayName: string
): ProjectDetail {
  const searchItem = toSearchItem(project, actor, ownerDisplayName)
  const files = [...(getMockProjectStore().projectFiles.get(project.projectId) ?? [])].map(
    (file) => ({
      fileId: file.fileId,
      fileUrl: file.fileUrl,
      originalName: file.originalName,
    })
  )

  return {
    content: project.content,
    createdAt: project.createdAt,
    description: searchItem.description,
    files,
    isLiked: searchItem.isLiked,
    likeCount: searchItem.likeCount,
    projectId: searchItem.projectId,
    tags: searchItem.tags,
    thumbnailUrl: searchItem.thumbnailUrl,
    title: searchItem.title,
    users: buildProjectMembers(project, ownerDisplayName),
    viewCount: searchItem.viewCount,
  }
}

/**
 * 공개 검색 필터(제목·설명 개별 대소문자 무시 일치, 태그 AND, 정렬, 페이지 범위, 계정별 좋아요)를 수행한다.
 * @param url 검색 요청 URL
 * @param actor 현재 로그인 사용자 또는 null
 * @param ownerDisplayName 사용자 1 프로필 이름
 * @returns 공개 검색 페이지 응답
 */
function buildSearchPage(
  url: URL,
  actor: MockSessionActor | null,
  ownerDisplayName: string
): ProjectSearchApiPage {
  const { page, size } = validateSearchPagination(url)
  const filterType = url.searchParams.get("filterType") ?? "LATEST"

  if (filterType !== "LATEST" && filterType !== "VIEW_COUNT") {
    throwProjectMockError(400, "INVALID_REQUEST", "지원하지 않는 정렬 조건입니다.")
  }

  const keyword = url.searchParams.get("keyword")?.trim().toLowerCase() ?? ""
  const selectedTags = url.searchParams
    .getAll("tags")
    .map((tag) => tag.trim())
    .filter(Boolean)
  const filteredProjects = getProjectCatalog()
    .filter((project) => project.status === "PUBLISHED" && project.isPublic)
    .filter((project) => {
      if (!keyword) {
        return true
      }

      return (
        project.title.toLowerCase().includes(keyword) ||
        project.description.toLowerCase().includes(keyword)
      )
    })
    .filter((project) => {
      if (selectedTags.length === 0) {
        return true
      }

      return selectedTags.every((tag) => project.tags.includes(tag))
    })
    .sort((first, second) => {
      if (filterType === "VIEW_COUNT") {
        return second.projectId - first.projectId
      }

      return (
        new Date(second.updatedAt).getTime() -
        new Date(first.updatedAt).getTime()
      )
    })

  const startIndex = page * size
  const content = filteredProjects
    .slice(startIndex, startIndex + size)
    .map((project) => toSearchItem(project, actor, ownerDisplayName))

  return {
    content,
    page,
    size,
    totalElements: filteredProjects.length,
    totalPages: size === 0 ? 0 : Math.ceil(filteredProjects.length / size),
  }
}

/**
 * 메인 홈 페이지용 인기 프로젝트와 카테고리 묶음을 생성한다.
 * @returns 홈 화면 Mock 데이터
 */
function buildHomeData(): HomeData {
  const publishedProjects = getProjectCatalog().filter(
    (project) => project.status === "PUBLISHED" && project.isPublic
  )
  const homeProjects: HomeProject[] = publishedProjects.map((project) => ({
    authorName:
      mockProjectAuthors[(project.projectId - 1) % mockProjectAuthors.length],
    likeCount: 60 + project.projectId * 37,
    projectId: project.projectId,
    tag: project.tags[0] ?? "Project",
    thumbnailUrl: project.thumbnailUrl,
    title: project.title,
    viewCount: 300 + project.projectId * 211,
  }))
  const categoryMap = new Map<string, HomeProject[]>()

  for (const item of homeProjects) {
    const bucket = categoryMap.get(item.tag) ?? []
    categoryMap.set(item.tag, [...bucket, item])
  }

  const categories: HomeCategory[] = Array.from(
    categoryMap,
    ([tag, projects]) => ({ projects, tag })
  )

  return {
    categories,
    popularProjects: homeProjects.slice(0, 6),
  }
}

/**
 * 로그인 사용자의 내 프로젝트 목록(역할 포함)을 생성한다.
 * @param url 요청 URL
 * @param actor 로그인한 본인 사용자
 * @returns 내 프로젝트 페이지
 */
function buildMyProjectsPage(
  url: URL,
  actor: MockSessionActor
): StoredMockProjectsPage {
  const store = getMockProjectStore()
  const rawPage = Number(url.searchParams.get("page"))
  const rawSize = Number(url.searchParams.get("size"))
  const page = Number.isFinite(rawPage) && rawPage >= 0 ? Math.floor(rawPage) : 0
  const size = Number.isFinite(rawSize) && rawSize >= 0 ? Math.floor(rawSize) : 9
  const status = url.searchParams.get("status") ?? "ALL"

  const myProjects = store.projects
    .filter(
      (project) =>
        project.ownerUserId === actor.id ||
        project.memberUserIds.includes(actor.id)
    )
    .map((project) => ({
      ...project,
      role:
        project.ownerUserId === actor.id
          ? ("OWNER" as const)
          : ("MEMBER" as const),
    }))
  const filtered =
    status === "ALL"
      ? myProjects
      : myProjects.filter((project) => project.status === status)
  const startIndex = page * size
  const content = filtered.slice(startIndex, startIndex + size)

  return {
    content,
    page,
    size,
    totalElements: filtered.length,
    totalPages: size === 0 ? 0 : Math.ceil(filtered.length / size),
  }
}

/**
 * 새 프로젝트 임시 초안을 생성한다.
 * @param body 생성 요청 본문
 * @param actor 로그인한 생성자
 * @returns 생성된 프로젝트 ID
 */
function createDraft(body: unknown, actor: MockSessionActor) {
  if (!isRecord(body) || typeof body.title !== "string" || !body.title.trim()) {
    throwProjectMockError(
      400,
      "PROJECT_TITLE_REQUIRED",
      "프로젝트 제목을 입력해주세요."
    )
  }

  const title = body.title.trim()

  if (title.length > MAX_PROJECT_TITLE_LENGTH) {
    throwProjectMockError(
      400,
      "INVALID_REQUEST",
      `프로젝트 제목은 최대 ${MAX_PROJECT_TITLE_LENGTH}자까지 입력할 수 있습니다.`
    )
  }

  const description = typeof body.description === "string" ? body.description : ""

  if (description.length > MAX_PROJECT_DESCRIPTION_LENGTH) {
    throwProjectMockError(
      400,
      "INVALID_REQUEST",
      `프로젝트 설명은 최대 ${MAX_PROJECT_DESCRIPTION_LENGTH.toLocaleString("ko-KR")}자까지 입력할 수 있습니다.`
    )
  }

  const store = getMockProjectStore()
  const now = new Date().toISOString()
  const project: StoredMockProject = {
    content: "",
    createdAt: now,
    description,
    isPublic: false,
    memberUserIds: [],
    ownerUserId: actor.id,
    projectId: store.nextProjectId,
    role: "OWNER",
    status: "DRAFT",
    tags: [],
    thumbnailUrl: null,
    title,
    updatedAt: now,
  }

  store.nextProjectId += 1
  store.projects.unshift(project)

  return {
    projectId: project.projectId,
  }
}

/**
 * 현재 Mock 저장소에 등록된 모든 파일 임시 URL 집합을 수집한다.
 * @returns 임시 파일 URL 집합
 */
function collectKnownEphemeralUrls(): ReadonlySet<string> {
  const urls = new Set<string>()

  for (const files of getMockProjectStore().projectFiles.values()) {
    for (const file of files) {
      if (file.fileUrl) {
        urls.add(file.fileUrl)
      }
    }
  }

  return urls
}

/**
 * 다섯 필드 전체 저장/발행 본문을 entity 공통 `validateProjectWritePayload`로 검증한다.
 * @param body API 요청 본문
 * @param mode 저장 또는 발행 여부
 * @param preservedOriginalThumbnail 기존에 저장되어 있던 대표 이미지 값
 * @returns 검증을 통과한 다섯 필드 객체
 */
function validateWriteBody(
  body: unknown,
  mode: "update" | "publish",
  preservedOriginalThumbnail?: string | null
) {
  if (!isRecord(body)) {
    throwProjectMockError(400, "INVALID_REQUEST", "요청 본문 형식이 올바르지 않습니다.")
  }

  const requiredKeys = [
    "title",
    "description",
    "content",
    "thumbnail",
    "tags",
  ] as const

  for (const key of requiredKeys) {
    if (!(key in body)) {
      if (key === "thumbnail" && mode === "publish") {
        throwProjectMockError(
          400,
          "PROJECT_THUMBNAIL_REQUIRED",
          "발행하려면 대표 이미지가 필요합니다."
        )
      }

      if (key === "title") {
        throwProjectMockError(
          400,
          "PROJECT_TITLE_REQUIRED",
          "프로젝트 제목은 필수입니다."
        )
      }

      throwProjectMockError(
        400,
        "INVALID_REQUEST",
        `${key} 필드가 요청에 포함되어야 합니다.`
      )
    }
  }

  if (typeof body.title !== "string") {
    throwProjectMockError(400, "PROJECT_TITLE_REQUIRED", "프로젝트 제목을 입력해주세요.")
  }
  if (typeof body.description !== "string") {
    throwProjectMockError(400, "INVALID_REQUEST", "프로젝트 설명 형식이 올바르지 않습니다.")
  }
  if (typeof body.content !== "string") {
    throwProjectMockError(400, "INVALID_REQUEST", "프로젝트 본문 형식이 올바르지 않습니다.")
  }
  if (typeof body.thumbnail !== "string") {
    throwProjectMockError(400, "INVALID_REQUEST", "대표 이미지 주소 형식이 올바르지 않습니다.")
  }
  if (!Array.isArray(body.tags) || body.tags.some((item) => typeof item !== "string")) {
    throwProjectMockError(400, "INVALID_REQUEST", "태그는 문자열 배열 형식이어야 합니다.")
  }

  const validation = validateProjectWritePayload(
    {
      content: body.content,
      description: body.description,
      tags: body.tags as string[],
      thumbnail: body.thumbnail,
      title: body.title,
    },
    mode,
    {
      knownEphemeralUrls: collectKnownEphemeralUrls(),
      preservedOriginalThumbnail: preservedOriginalThumbnail ?? undefined,
    }
  )

  if (!validation.ok) {
    throwProjectMockError(400, validation.code, validation.message)
  }

  return validation.payload
}

/**
 * FormData 또는 직렬화된 파일 업로드 본문에서 파일 메타 정보를 추출한다.
 * @param body 요청 본문
 * @returns 추출된 파일 정보 또는 undefined
 */
function extractUploadedFile(body: unknown): UploadedFileLike | undefined {
  if (typeof FormData !== "undefined" && body instanceof FormData) {
    const formFile = body.get("file")

    if (typeof File !== "undefined" && formFile instanceof File) {
      return {
        name: formFile.name,
        size: formFile.size,
        type: formFile.type,
      }
    }

    return undefined
  }

  if (isRecord(body) && body.__mockSerializedFile === true) {
    const candidate = body.file
    if (
      isRecord(candidate) &&
      typeof candidate.name === "string" &&
      typeof candidate.size === "number" &&
      typeof candidate.type === "string"
    ) {
      return {
        name: candidate.name,
        size: candidate.size,
        type: candidate.type,
      }
    }
  }

  return undefined
}

/**
 * 목적별 파일 업로드를 검증하고 프로젝트 파일 목록에 등록한다.
 * @param projectId 대상 프로젝트 ID
 * @param url 요청 URL
 * @param body 요청 본문
 * @returns 발급된 파일 ID와 30분 유효 서명 URL
 */
function uploadProjectFile(projectId: number, url: URL, body: unknown) {
  const store = getMockProjectStore()
  const purpose = url.searchParams.get("purpose") ?? "CONTENT_IMAGE"

  if (!allowedMockFilePurposes.has(purpose)) {
    throwProjectMockError(400, "INVALID_REQUEST", "지원하지 않는 업로드 목적입니다.")
  }

  const formFile = extractUploadedFile(body)

  if (!formFile) {
    throwProjectMockError(400, "INVALID_REQUEST", "업로드할 파일이 없습니다.")
  }

  if (formFile.size > MAX_PROJECT_FILE_SIZE_BYTES) {
    throwProjectMockError(
      400,
      "FILE_SIZE_EXCEEDED",
      "파일 크기는 최대 100MB까지 허용됩니다."
    )
  }

  if (purpose === "CONTENT_IMAGE" || purpose === "THUMBNAIL") {
    const issue = validateProjectUploadImageFile(formFile)
    if (issue) {
      throwProjectMockError(
        400,
        issue.code === "FILE_SIZE_EXCEEDED"
          ? "FILE_SIZE_EXCEEDED"
          : "INVALID_FILE_TYPE",
        issue.message
      )
    }
  }

  const fileId = store.nextFileId
  store.nextFileId += 1
  const encodedName = encodeURIComponent(formFile.name || "upload.png")
  const fileUrl = `https://campus-polio.local/mock-s3/projects/${projectId}/files/${fileId}/${encodedName}?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=1800&X-Amz-Signature=mock`
  const currentFiles = store.projectFiles.get(projectId) ?? []

  store.projectFiles.set(projectId, [
    ...currentFiles,
    {
      contentType:
        formFile.type ||
        (formFile.name.toLowerCase().endsWith(".png")
          ? "image/png"
          : "image/jpeg"),
      fileId,
      fileSize: formFile.size,
      fileUrl,
      originalName: formFile.name,
    },
  ])

  return { fileId, fileUrl }
}

/**
 * OWNER 권한 확인 후 지정된 파일 ID를 삭제한다.
 * @param fileId 삭제할 파일 ID
 * @param actor 로그인한 요청자
 */
function removeProjectFile(fileId: number, actor: MockSessionActor) {
  const store = getMockProjectStore()

  for (const [projectId, files] of store.projectFiles.entries()) {
    const fileIndex = files.findIndex((item) => item.fileId === fileId)
    if (fileIndex === -1) {
      continue
    }

    const project = findStoredProject(projectId)
    if (!project) {
      throwProjectMockError(404, "PROJECT_NOT_FOUND", "프로젝트를 찾을 수 없습니다.")
    }

    if (!isStoredProjectOwner(project, actor)) {
      throwProjectMockError(
        403,
        "PROJECT_FORBIDDEN",
        "프로젝트 소유자만 파일을 삭제할 수 있습니다."
      )
    }

    store.projectFiles.set(
      projectId,
      files.filter((item) => item.fileId !== fileId)
    )
    return
  }

  throwProjectMockError(404, "NOT_FOUND", "삭제할 파일을 찾을 수 없습니다.")
}

/**
 * AI 코드 리뷰 Mock 응답을 생성한다.
 * @param project 리뷰 대상 프로젝트
 * @returns AI 코드 리뷰 결과
 */
function buildProjectReview(project: StoredMockProject): ProjectReview {
  const hasContent = project.content.trim().length > 0
  const tagSummary =
    project.tags.length > 0 ? project.tags.join(", ") : "분류 태그 없음"

  return {
    categories: [
      {
        category: "구조",
        comment: "기능 단위 설명은 분리되어 있으나 핵심 흐름을 더 짧게 요약하면 좋습니다.",
        score: hasContent ? 86 : 70,
      },
      {
        category: "안정성",
        comment: "주요 오류 상황을 사용자 메시지와 재시도 흐름으로 보완할 여지가 있습니다.",
        score: 82,
      },
      {
        category: "협업성",
        comment: "역할과 산출물이 잘 드러나 팀 프로젝트 맥락을 파악하기 쉽습니다.",
        score: 90,
      },
    ],
    criticalIssues: [
      {
        description:
          "프로젝트 설명에서 API 실패, 빈 데이터, 권한 오류 같은 주요 실패 시나리오가 충분히 드러나지 않습니다.",
        solution:
          "README 또는 본문에 실패 상태별 대응 방식과 검증 결과를 짧게 추가하세요.",
        title: "핵심 실패 경로 문서화 부족",
      },
    ],
    interviewQuestions: [
      "가장 복잡했던 상태 전이는 무엇이고, 어떻게 단순화했나요?",
      "현재 구조에서 API 응답 형식이 바뀐다면 어떤 계층을 먼저 수정하나요?",
      "사용자에게 노출되는 오류 메시지는 어떤 기준으로 분류했나요?",
    ],
    refactoringSuggestions: [
      {
        description:
          "서버 응답을 화면 모델로 바꾸는 코드가 커지면 entity 계층에 정규화 함수를 두는 편이 유지보수에 유리합니다.",
        exampleCode:
          "function normalizeProject(response) {\n  return {\n    ...response,\n    tags: Array.isArray(response.tags) ? response.tags : [],\n  }\n}",
        title: "API 경계 정규화 함수 분리",
      },
    ],
    strengths: [
      {
        description:
          "사용자 문제와 해결 방향이 제목, 설명, 태그를 통해 빠르게 파악됩니다.",
        title: "문제 정의가 명확함",
      },
      {
        description:
          "첨부 파일과 프로젝트 소개가 함께 제공되어 구현 맥락을 추적하기 쉽습니다.",
        title: "산출물 연결성",
      },
    ],
    summary: `${project.title}는 ${tagSummary} 맥락이 분명한 프로젝트입니다. 설명과 산출물 연결은 좋지만, 코드 구조와 예외 처리 의도를 더 명확히 남기면 리뷰 완성도가 높아집니다.`,
    totalScore: project.status === "PUBLISHED" ? 88 : 74,
    warnings: [
      {
        description:
          "기능 구현 결과는 확인되지만 왜 현재 구조를 선택했는지 판단 근거가 부족합니다.",
        solution:
          "컴포넌트 분리 기준, API 경계, 상태 관리 범위를 한 단락으로 정리하세요.",
        title: "리팩토링 근거 보강 필요",
      },
      {
        description:
          "성공 흐름 외에 인증 실패, 네트워크 실패, 빈 응답 테스트 관점이 더 필요합니다.",
        solution:
          "실패 응답과 edge case를 검증한 체크리스트를 프로젝트 본문에 추가하세요.",
        title: "테스트 관점 확장 필요",
      },
    ],
  }
}

/**
 * 프로젝트 관련 Mock API 요청(`/api/home`, `/api/users/me/projects`, `/api/projects/**`)을 처리한다.
 * @param context 세션 해석 결과와 요청 정보
 * @returns 처리된 Mock 응답 또는 프로젝트 경로가 아닐 때 undefined
 */
function handleProjectMockRequest(
  context: MockProjectRequestContext
): ApiResponse<unknown> | undefined {
  const { actor, body, getOwnerDisplayName, method, requireActor, url } = context
  const ownerDisplayName = getOwnerDisplayName()

  if (url.pathname === "/api/home" && method === "GET") {
    return {
      data: buildHomeData(),
      success: true,
    }
  }

  if (url.pathname === "/api/users/me/projects" && method === "GET") {
    const requiredActor = requireActor()
    return {
      data: buildMyProjectsPage(url, requiredActor),
      success: true,
    }
  }

  if (url.pathname === "/api/projects" && method === "GET") {
    return {
      data: buildSearchPage(url, actor, ownerDisplayName),
      success: true,
    }
  }

  if (url.pathname === "/api/projects" && method === "POST") {
    const requiredActor = requireActor()
    return {
      data: createDraft(body, requiredActor),
      success: true,
    }
  }

  const deleteMatch = url.pathname.match(/^\/api\/projects\/files\/(\d+)$/)
  if (deleteMatch && method === "DELETE") {
    const requiredActor = requireActor()
    removeProjectFile(Number(deleteMatch[1]), requiredActor)
    return { success: true }
  }

  if (/^\/api\/projects\/files\/[^/]+$/.test(url.pathname)) {
    throwProjectMockError(404, "NOT_FOUND", "삭제할 파일을 찾을 수 없습니다.")
  }

  const projectMatch = url.pathname.match(/^\/api\/projects\/(\d+)(?:\/|$)/)
  if (projectMatch) {
    const projectId = Number(projectMatch[1])
    const project = findStoredProject(projectId)

    if (url.pathname === `/api/projects/${projectId}` && method === "GET") {
      if (!project || !canReadStoredProject(project, actor)) {
        throwProjectMockError(404, "PROJECT_NOT_FOUND", "프로젝트를 찾을 수 없습니다.")
      }

      return {
        data: toProjectDetail(project, actor, ownerDisplayName),
        success: true,
      }
    }

    if (url.pathname === `/api/projects/${projectId}/files` && method === "GET") {
      if (!project || !canReadStoredProject(project, actor)) {
        throwProjectMockError(404, "PROJECT_NOT_FOUND", "프로젝트를 찾을 수 없습니다.")
      }

      return {
        data: [...(getMockProjectStore().projectFiles.get(project.projectId) ?? [])],
        success: true,
      }
    }

    if (url.pathname === `/api/projects/${projectId}` && method === "PATCH") {
      const requiredActor = requireActor()
      if (!project) {
        throwProjectMockError(404, "PROJECT_NOT_FOUND", "프로젝트를 찾을 수 없습니다.")
      }
      if (!isStoredProjectOwner(project, requiredActor)) {
        throwProjectMockError(
          403,
          "PROJECT_FORBIDDEN",
          "프로젝트 소유자만 수정할 수 있습니다."
        )
      }

      const next = validateWriteBody(body, "update", project.thumbnailUrl)
      project.title = next.title
      project.description = next.description
      project.content = next.content
      project.thumbnailUrl = next.thumbnail || null
      project.tags = next.tags
      project.updatedAt = new Date().toISOString()

      return {
        data: { projectId: project.projectId },
        success: true,
      }
    }

    if (url.pathname === `/api/projects/${projectId}/publish` && method === "POST") {
      const requiredActor = requireActor()
      if (!project) {
        throwProjectMockError(404, "PROJECT_NOT_FOUND", "프로젝트를 찾을 수 없습니다.")
      }
      if (!isStoredProjectOwner(project, requiredActor)) {
        throwProjectMockError(
          403,
          "PROJECT_FORBIDDEN",
          "프로젝트 소유자만 발행할 수 있습니다."
        )
      }
      if (!requiredActor.universityVerified) {
        throwProjectMockError(
          403,
          "PROJECT_PUBLISH_FORBIDDEN",
          "학교 이메일 인증을 완료해야 발행할 수 있습니다."
        )
      }

      const next = validateWriteBody(body, "publish", project.thumbnailUrl)
      project.title = next.title
      project.description = next.description
      project.content = next.content
      project.thumbnailUrl = next.thumbnail
      project.tags = next.tags
      project.status = "PUBLISHED"
      project.isPublic = true
      project.updatedAt = new Date().toISOString()

      return { success: true }
    }

    if (url.pathname === `/api/projects/${projectId}/files` && method === "POST") {
      const requiredActor = requireActor()
      if (!project) {
        throwProjectMockError(404, "PROJECT_NOT_FOUND", "프로젝트를 찾을 수 없습니다.")
      }
      if (!isStoredProjectOwner(project, requiredActor)) {
        throwProjectMockError(
          403,
          "PROJECT_FORBIDDEN",
          "프로젝트 소유자만 파일을 업로드할 수 있습니다."
        )
      }

      return {
        data: uploadProjectFile(project.projectId, url, body),
        success: true,
      }
    }

    if (url.pathname === `/api/projects/${projectId}/review` && method === "POST") {
      if (!project) {
        throwProjectMockError(404, "PROJECT_NOT_FOUND", "프로젝트를 찾을 수 없습니다.")
      }

      return {
        data: buildProjectReview(project),
        success: true,
      }
    }
  }

  if (/^\/api\/projects(?:\/|$)/.test(url.pathname)) {
    throwProjectMockError(404, "NOT_FOUND", "요청한 프로젝트 경로를 찾을 수 없습니다.")
  }

  return undefined
}

/**
 * 포트폴리오 Mock 연결 검증에 필요한 프로젝트 요약과 공개 발행 여부만 반환한다.
 * @param projectId 조회할 프로젝트 ID
 * @returns 프로젝트 요약 또는 undefined
 */
function findProjectSummary(
  projectId: number
): MockPortfolioProjectSummary | undefined {
  const project = findStoredProject(projectId)

  if (!project) {
    return undefined
  }

  return {
    description: project.description,
    isPubliclyPublished: project.status === "PUBLISHED" && project.isPublic,
    projectId: project.projectId,
    thumbnailUrl: project.thumbnailUrl,
    title: project.title,
  }
}

export const projectMockService: MockProjectService = {
  findProjectSummary,
  handleRequest: handleProjectMockRequest,
}
