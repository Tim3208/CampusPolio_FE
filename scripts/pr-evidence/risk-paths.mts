export type PrTier = 'light' | 'logic' | 'ui'

export interface RiskHit {
  path: string
  rule: string
}

export interface ClassificationResult {
  tier: PrTier
  tierLabel: string
  riskHits: RiskHit[]
  testFiles: string[]
  storyFiles: string[]
  uiFiles: string[]
  touchesApiContract: boolean
  touchesAuthOrSecurity: boolean
  totalChangedLines: number
}

interface RiskRule {
  label: string
  test: (filePath: string) => boolean
}

const RISK_RULES: RiskRule[] = [
  {
    label: '인증·로그인·학교 이메일 인증',
    test: (p) =>
      /^src\/(features\/auth\/|entities\/user\/|app\/(login|verify-email)\/|widgets\/(login|verify-email)\/)/.test(p),
  },
  {
    label: '공통 API 클라이언트·환경설정·Next.js rewrite/계측 설정',
    test: (p) => /^(src\/shared\/(api|config)\/|next\.config\.ts$|src\/instrumentation)/.test(p),
  },
  {
    label: '백엔드 API 명세 및 도메인 API 연동',
    test: (p) => /^(api\.md$|src\/entities\/[^/]+\/api\/)/.test(p),
  },
  {
    label: '방문 분석(GA4)·클라이언트 오류 수집(Sentry)',
    test: (p) => /^(src\/shared\/lib\/analytics\/|sentry\..*\.[cm]?[jt]s$)/.test(p),
  },
  {
    label: 'CI 워크플로우·Storybook 설정·패키지 의존성',
    test: (p) => /^(\.github\/workflows\/|\.storybook\/|package\.json$|package-lock\.json$)/.test(p),
  },
]

const API_CONTRACT_PATTERNS = [/^api\.md$/, /^src\/entities\/[^/]+\/api\//, /^src\/shared\/api\//]

const AUTH_SECURITY_PATTERNS = [
  /^src\/features\/auth\//,
  /^src\/entities\/user\//,
  /^src\/shared\/config\//,
  /^next\.config\.ts$/,
]

const UI_PATH_PATTERNS = [
  /^src\/(app|widgets|features|shared\/ui)\//,
  /^src\/.*\.css$/,
]

const STORY_PATH_PATTERNS = [/\.stories\.[cm]?[jt]sx?$/]

const TEST_PATH_PATTERNS = [
  /(^|\/)(tests?|__tests__)\//,
  /\.(test|spec)\.[cm]?[jt]sx?$/,
  /\.stories\.[cm]?[jt]sx?$/,
]

const DOC_ONLY_PATTERNS = [
  /^docs\//,
  /^\.github\/pull_request_template\.md$/,
  /^README\.md$/,
  /^AGENTS\.md$/,
  /^CLAUDE\.md$/,
  /\.md$/,
]

/**
 * 변경된 파일 경로 목록과 변경 줄 수를 바탕으로 PR 티어(경량/로직·API/UI),
 * 위험 경로 여부, 테스트·스토리·UI·API/보안 접촉 여부를 분류한다.
 */
export function classifyChangedFiles(files: string[], totalChangedLines: number): ClassificationResult {
  const normalized = files.map((f) => f.replaceAll('\\', '/'))

  const riskHits: RiskHit[] = []
  const testFiles: string[] = []
  const storyFiles: string[] = []
  const uiFiles: string[] = []
  let touchesApiContract = false
  let touchesAuthOrSecurity = false

  for (const filePath of normalized) {
    for (const rule of RISK_RULES) {
      if (rule.test(filePath)) {
        riskHits.push({ path: filePath, rule: rule.label })
        break
      }
    }
    if (STORY_PATH_PATTERNS.some((re) => re.test(filePath))) {
      storyFiles.push(filePath)
    }
    if (TEST_PATH_PATTERNS.some((re) => re.test(filePath))) {
      testFiles.push(filePath)
    } else if (UI_PATH_PATTERNS.some((re) => re.test(filePath))) {
      uiFiles.push(filePath)
    }
    if (API_CONTRACT_PATTERNS.some((re) => re.test(filePath))) {
      touchesApiContract = true
    }
    if (AUTH_SECURITY_PATTERNS.some((re) => re.test(filePath))) {
      touchesAuthOrSecurity = true
    }
  }

  const allDocsOnly = normalized.length > 0 && normalized.every((f) => DOC_ONLY_PATTERNS.some((re) => re.test(f)))
  const isTinyNonRisk = totalChangedLines <= 10 && riskHits.length === 0 && uiFiles.length === 0

  let tier: PrTier
  if (allDocsOnly || isTinyNonRisk) {
    tier = 'light'
  } else if (uiFiles.length > 0 || storyFiles.length > 0) {
    tier = 'ui'
  } else {
    tier = 'logic'
  }

  const tierLabel =
    tier === 'light'
      ? '경량 (문서·오타·10줄 이하)'
      : tier === 'ui'
        ? 'UI (화면·스토리 포함)'
        : '로직·API·설정'

  return {
    tier,
    tierLabel,
    riskHits,
    testFiles,
    storyFiles,
    uiFiles,
    touchesApiContract,
    touchesAuthOrSecurity,
    totalChangedLines,
  }
}

/**
 * 공개 저장소(`pr-evidence` 브랜치) 증빙 업로드 시 민감 파일이나 로컬 자료가
 * 실수로 포함되지 않도록 차단할 경로인지 검사한다.
 */
export function isBlockedEvidenceFile(filePath: string): string | null {
  const normalized = filePath.replaceAll('\\', '/').toLowerCase()
  const base = normalized.split('/').pop() ?? ''

  if (base.startsWith('.env') || base.endsWith('.key') || base.endsWith('.pem')) {
    return '환경 변수 또는 비밀 키 파일'
  }
  if (/(service[-_]?account|credentials|secret|token|cookie)/.test(base)) {
    return '인증·비밀 정보 의심 파일명'
  }
  if (/^[a-z0-9-]+-[0-9a-f]{12}\.json$/.test(base)) {
    return 'GCP 서비스 계정 키 의심 파일명'
  }
  if (/(^|\/)(datas|tools)(\/|$)/.test(normalized)) {
    return 'Git 제외 로컬 자료(datas/tools) 의심 경로'
  }
  const allowedExt = /\.(png|jpe?g|webp|gif|webm|mp4|txt|log|md|json)$/
  if (!allowedExt.test(base)) {
    return '허용되지 않은 증빙 파일 확장자'
  }
  return null
}

const SECRET_CONTENT_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  { label: '개인 키 블록(PRIVATE KEY)', pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { label: 'GCP 서비스 계정 JSON', pattern: /"type"\s*:\s*"service_account"/ },
  { label: 'Bearer 인증 토큰', pattern: /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/ },
  { label: 'GitHub 액세스 토큰', pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { label: 'Google API 키', pattern: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  { label: 'Google OAuth 클라이언트 시크릿', pattern: /\bGOCSPX-[0-9A-Za-z_-]{16,}\b/ },
  { label: 'Sentry DSN 키', pattern: /https:\/\/[0-9a-f]{20,}@[^\s/]*sentry\.io\/\d+/i },
  {
    label: '세션 쿠키 헤더',
    pattern: /\b(?:Set-Cookie|Cookie)\s*:\s*[^\r\n]*(?:__Host-|session|sid|jsessionid|access_token|refresh_token)/i,
  },
]

/**
 * 텍스트·JSON 증빙 파일 본문에 개인 키·토큰·OAuth 시크릿·세션 쿠키가 섞여 있는지 검사한다.
 */
export function scanEvidenceContentForSecrets(content: string): string | null {
  for (const { label, pattern } of SECRET_CONTENT_PATTERNS) {
    if (pattern.test(content)) {
      return label
    }
  }
  return null
}
