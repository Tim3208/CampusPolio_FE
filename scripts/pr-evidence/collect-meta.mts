import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { classifyChangedFiles } from './risk-paths.mts'
import type { ClassificationResult } from './risk-paths.mts'

interface FileChange {
  status: string
  path: string
  added: number
  deleted: number
}

interface TestAuditSummary {
  addedFiles: string[]
  modifiedFiles: string[]
  deletedFiles: string[]
  addedSkips: number
  removedCases: number
  addedCases: number
  a11yWeakenedLines: number
  apiSpecEdited: boolean
}

export interface PrMetaReport {
  baseRef: string
  headBranch: string
  files: FileChange[]
  classification: ClassificationResult
  tests: TestAuditSummary
  issueRefs: string[]
  docRefs: string[]
}

/** Git 명령을 UTF-8 경로 이스케이프 없이 실행한다. */
function runGit(args: string[], cwd: string): string {
  return execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  }).trimEnd()
}

/** NUL 구분 출력 파싱을 위해 후행 개행을 보존한 Git 명령을 실행한다. */
function runGitRaw(args: string[], cwd: string): string {
  return execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  })
}

/** 기본 비교 기준 브랜치(`origin/main` -> `main` -> `HEAD~1`)를 결정한다. */
function resolveDefaultBase(cwd: string): string {
  for (const candidate of ['origin/main', 'main']) {
    try {
      runGit(['rev-parse', '--verify', candidate], cwd)
      return candidate
    } catch {
      // 다음 후보를 확인한다.
    }
  }
  return 'HEAD~1'
}

/** 브랜치명과 커밋 메시지에서 참조된 GitHub 이슈 번호(`#18`, `issue14` 등)를 추출한다. */
function detectReferencedIssues(repoRoot: string, baseRef: string, headBranch: string): string[] {
  const found = new Set<string>()
  let commitText = ''
  try {
    commitText = runGit(['log', '--format=%s%n%b', `${baseRef}..HEAD`], repoRoot)
  } catch {
    commitText = ''
  }

  const combined = `${headBranch}\n${commitText}`
  for (const match of combined.matchAll(/(?:^|[\s([,/])#(\d+)\b/g)) {
    if (match[1]) found.add(`#${match[1]}`)
  }
  for (const match of combined.matchAll(/\bissue[-_ ]?(\d+)\b/gi)) {
    if (match[1]) found.add(`#${match[1]}`)
  }
  return [...found].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)))
}

/** 변경 파일과 커밋 메시지에서 참조된 `docs/ai/` 설계 문서를 추출한다. */
function detectReferencedDocs(files: FileChange[], repoRoot: string, baseRef: string): string[] {
  const found = new Set<string>()
  for (const f of files) {
    if (/^docs\/ai\/.+\.md$/i.test(f.path) && f.path !== 'docs/ai/README.md') {
      found.add(f.path)
    }
  }
  try {
    const commitText = runGit(['log', '--format=%s%n%b', `${baseRef}..HEAD`], repoRoot)
    for (const match of commitText.matchAll(/\bdocs\/ai\/[a-zA-Z0-9._-]+\.md\b/g)) {
      found.add(match[0])
    }
  } catch {
    // 커밋 로그 조회 실패 시 변경 파일 목록만 사용한다.
  }
  return [...found].sort()
}

/**
 * 기준 브랜치(`baseRef`) 대비 현재 HEAD의 변경 파일, 테스트·스토리 변경·스킵·약화 지표,
 * `api.md` 수정 여부, PR 티어, 위험 경로, 관련 이슈·설계 문서를 수집한다.
 */
export function collectPrMeta(
  repoRoot: string,
  baseRef?: string,
  explicitIssues?: string[],
  explicitDocRefs?: string[],
): PrMetaReport {
  const effectiveBase = baseRef ?? resolveDefaultBase(repoRoot)
  const headBranch = runGit(['rev-parse', '--abbrev-ref', 'HEAD'], repoRoot)

  const nameStatusTokens = runGitRaw(['diff', '--name-status', '-z', `${effectiveBase}...HEAD`], repoRoot).split('\0')
  const numstatTokens = runGitRaw(['diff', '--numstat', '-z', `${effectiveBase}...HEAD`], repoRoot).split('\0')

  const statMap = new Map<string, { added: number; deleted: number }>()
  for (let i = 0; i < numstatTokens.length; i += 1) {
    const entry = numstatTokens[i]
    if (!entry) continue
    const [addedStr, deletedStr, restPath] = entry.split('\t')
    const added = addedStr === '-' ? 0 : Number.parseInt(addedStr, 10) || 0
    const deleted = deletedStr === '-' ? 0 : Number.parseInt(deletedStr, 10) || 0
    // -z 모드에서 rename/copy는 restPath가 비어 있고 다음 두 NUL 토큰이 oldPath, newPath다.
    let targetPath = restPath
    if (targetPath === '') {
      targetPath = numstatTokens[i + 2] ?? numstatTokens[i + 1] ?? ''
      i += 2
    }
    if (targetPath) {
      statMap.set(targetPath.replaceAll('\\', '/'), { added, deleted })
    }
  }

  const files: FileChange[] = []
  let totalChangedLines = 0

  for (let i = 0; i < nameStatusTokens.length; i += 1) {
    const status = nameStatusTokens[i]
    if (!status) continue
    let filePath: string | undefined
    if (status.startsWith('R') || status.startsWith('C')) {
      filePath = nameStatusTokens[i + 2]
      i += 2
    } else {
      filePath = nameStatusTokens[i + 1]
      i += 1
    }
    if (!filePath) continue
    const normalizedPath = filePath.replaceAll('\\', '/')
    const stat = statMap.get(normalizedPath) ?? { added: 0, deleted: 0 }
    totalChangedLines += stat.added + stat.deleted
    files.push({ status, path: normalizedPath, added: stat.added, deleted: stat.deleted })
  }

  const classification = classifyChangedFiles(
    files.map((f) => f.path),
    totalChangedLines,
  )

  const testSet = new Set(classification.testFiles)
  const addedFiles: string[] = []
  const modifiedFiles: string[] = []
  const deletedFiles: string[] = []
  let apiSpecEdited = false

  for (const f of files) {
    if (testSet.has(f.path)) {
      if (f.status === 'A') addedFiles.push(f.path)
      else if (f.status === 'D') deletedFiles.push(f.path)
      else modifiedFiles.push(f.path)
    }
    if (f.path === 'api.md') {
      apiSpecEdited = true
    }
  }

  let addedSkips = 0
  let removedCases = 0
  let addedCases = 0
  let a11yWeakenedLines = 0

  if (classification.testFiles.length > 0) {
    const testDiff = runGit(
      ['diff', '-U0', `${effectiveBase}...HEAD`, '--', ...classification.testFiles],
      repoRoot,
    )
    for (const line of testDiff.split(/\r?\n/)) {
      if (line.startsWith('+++') || line.startsWith('---')) continue
      if (line.startsWith('+')) {
        if (
          /\b(?:it|test|describe)\.(?:skip|todo|only|skipIf|runIf)\s*\(/.test(line) ||
          /\b(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(/.test(line)
        ) {
          addedSkips += 1
        }
        if (/\b(?:it|test)\s*\(/.test(line)) {
          addedCases += 1
        }
        if (/a11y[\s\S]*test\s*:\s*['"](?:off|todo)['"]/.test(line) || /\btest\s*:\s*['"]off['"]/.test(line)) {
          a11yWeakenedLines += 1
        }
      } else if (line.startsWith('-')) {
        if (/\b(?:it|test)\s*\(/.test(line)) {
          removedCases += 1
        }
      }
    }
  }

  const normalizedExplicitIssues = (explicitIssues ?? [])
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => (s.startsWith('#') ? s : /^\d+$/.test(s) ? `#${s}` : s))
  const issueRefs =
    normalizedExplicitIssues.length > 0
      ? [...new Set(normalizedExplicitIssues)]
      : detectReferencedIssues(repoRoot, effectiveBase, headBranch)

  const docRefs =
    explicitDocRefs && explicitDocRefs.length > 0
      ? [...new Set(explicitDocRefs.map((s) => s.replaceAll('\\', '/')))]
      : detectReferencedDocs(files, repoRoot, effectiveBase)

  return {
    baseRef: effectiveBase,
    headBranch,
    files,
    classification,
    tests: {
      addedFiles,
      modifiedFiles,
      deletedFiles,
      addedSkips,
      removedCases,
      addedCases,
      a11yWeakenedLines,
      apiSpecEdited,
    },
    issueRefs,
    docRefs,
  }
}

/** 수집 결과를 PR 본문 5절에 그대로 붙여 넣을 수 있는 마크다운 블록으로 변환한다. */
export function formatPrMetaMarkdown(report: PrMetaReport): string {
  const { classification, tests, files, baseRef, headBranch, issueRefs, docRefs } = report
  const lines: string[] = []

  lines.push(`### 자동 수집 요약 (\`${baseRef}...${headBranch}\`)`)
  lines.push('')
  lines.push('| 항목 | 값 |')
  lines.push('| --- | --- |')
  lines.push(`| 권장 PR 유형 | **${classification.tierLabel}** |`)
  lines.push(`| 변경 규모 | 파일 ${files.length}개, 총 ${classification.totalChangedLines}줄 |`)
  lines.push(
    `| 위험 경로 접촉 | ${classification.riskHits.length > 0 ? `**예 (${classification.riskHits.length}건) — 독립 Diff 감사 필수**` : '아니오'} |`,
  )
  lines.push(
    `| UI·스토리 변경 | UI 파일 ${classification.uiFiles.length}개 / 스토리 파일 ${classification.storyFiles.length}개 |`,
  )
  lines.push(
    `| 테스트·스토리 파일 변화 | 추가 ${tests.addedFiles.length} / 수정 ${tests.modifiedFiles.length} / 삭제 ${tests.deletedFiles.length} |`,
  )
  lines.push(
    `| 테스트 케이스 변화(추정) | 추가 +${tests.addedCases} / 삭제 -${tests.removedCases} / 신규 skip·todo +${tests.addedSkips} / a11y 약화 의심 +${tests.a11yWeakenedLines} |`,
  )

  if (tests.apiSpecEdited) {
    lines.push('')
    lines.push(
      '> [!WARNING]\n> `api.md` 변경 감지: 프론트엔드 문서 정리만으로 백엔드 API 계약 의미를 변경하지 않았는지 확정 계약 근거를 확인하세요.',
    )
  }

  if (classification.uiFiles.length > 0 && classification.storyFiles.length === 0) {
    lines.push('')
    lines.push(
      '> [!NOTE]\n> UI 파일 변경이 있으나 `*.stories.tsx` 변경이 없습니다. `AGENTS.md` 6절에 따라 스토리 갱신 필요 여부 또는 상위 스토리 확인 근거를 PR 본문에 적으세요.',
    )
  }

  if (
    tests.deletedFiles.length > 0 ||
    tests.addedSkips > 0 ||
    tests.a11yWeakenedLines > 0 ||
    tests.removedCases > tests.addedCases
  ) {
    lines.push('')
    lines.push(
      '> [!WARNING]\n> 테스트·스토리 삭제 또는 약화 징후가 감지되었습니다. PR 본문과 독립 Diff 감사에서 정당한 사유를 반드시 확인하세요.',
    )
  }

  if (classification.riskHits.length > 0) {
    lines.push('')
    lines.push('#### 위험 경로 상세')
    for (const hit of classification.riskHits) {
      lines.push(`- \`${hit.path}\` — ${hit.rule}`)
    }
  }

  if (tests.deletedFiles.length > 0 || tests.modifiedFiles.length > 0) {
    lines.push('')
    lines.push('#### 수정·삭제된 테스트·스토리 파일')
    for (const p of tests.deletedFiles) lines.push(`- [삭제] \`${p}\``)
    for (const p of tests.modifiedFiles) lines.push(`- [수정] \`${p}\``)
  }

  if (issueRefs.length > 0 || docRefs.length > 0) {
    lines.push('')
    lines.push('#### 감지된 관련 이슈·설계 문서 (PR 1절 참조)')
    if (issueRefs.length > 0) {
      lines.push(`- **이슈:** ${issueRefs.join(', ')}`)
    }
    if (docRefs.length > 0) {
      lines.push(`- **설계 문서:** ${docRefs.map((d) => `\`${d}\``).join(', ')}`)
    }
  }

  return lines.join('\n')
}

/** CLI 인자를 파싱한다. */
function parseCliArgs(argv: string[]): {
  base?: string
  format: 'markdown' | 'json'
  issues?: string[]
  refs?: string[]
} {
  let base: string | undefined
  let format: 'markdown' | 'json' = 'markdown'
  let issues: string[] | undefined
  let refs: string[] | undefined

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--base' && argv[i + 1]) {
      base = argv[i + 1]
      i += 1
    } else if (arg === '--format' && (argv[i + 1] === 'json' || argv[i + 1] === 'markdown')) {
      format = argv[i + 1] as 'markdown' | 'json'
      i += 1
    } else if (arg === '--issues' && argv[i + 1]) {
      issues = argv[i + 1]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      i += 1
    } else if (arg === '--refs' && argv[i + 1]) {
      refs = argv[i + 1]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      i += 1
    }
  }
  return { base, format, issues, refs }
}

if (import.meta.url === new URL(`file://${resolve(process.argv[1] ?? '').replaceAll('\\', '/')}`).href) {
  const repoRoot = process.cwd()
  const { base, format, issues, refs } = parseCliArgs(process.argv.slice(2))
  const report = collectPrMeta(repoRoot, base, issues, refs)
  if (format === 'json') {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log(formatPrMetaMarkdown(report))
  }
}
