import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { collectPrMeta, formatPrMetaMarkdown } from './collect-meta.mts'

interface DraftPromptOptions {
  base?: string
  issues?: string[]
  refs?: string[]
  notes?: string
  notesFile?: string
  evidenceFile?: string
  outPath: string
  copy: boolean
  openGemini: boolean
  maxDiffChars: number
}

/** CLI 인자를 파싱해 프롬프트 생성 옵션을 반환한다. */
function parseArgs(argv: string[]): DraftPromptOptions {
  const opts: DraftPromptOptions = {
    outPath: '.pr-evidence-tmp/neon-pr-prompt.md',
    copy: false,
    openGemini: false,
    maxDiffChars: 24_000,
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = argv[i + 1]
    if (arg === '--base' && next) {
      opts.base = next
      i += 1
    } else if (arg === '--issues' && next) {
      opts.issues = next
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      i += 1
    } else if (arg === '--refs' && next) {
      opts.refs = next
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      i += 1
    } else if (arg === '--notes' && next) {
      opts.notes = next
      i += 1
    } else if (arg === '--notes-file' && next) {
      opts.notesFile = next
      i += 1
    } else if (arg === '--evidence-file' && next) {
      opts.evidenceFile = next
      i += 1
    } else if (arg === '--out' && next) {
      opts.outPath = next
      i += 1
    } else if (arg === '--copy') {
      opts.copy = true
    } else if (arg === '--open-gemini') {
      opts.openGemini = true
    } else if (arg === '--max-diff-chars' && next) {
      const n = Number.parseInt(next, 10)
      if (Number.isFinite(n) && n >= 2000) opts.maxDiffChars = n
      i += 1
    }
  }
  return opts
}

/** Git 명령을 실행해 UTF-8 문자열을 반환한다. */
function runGit(args: string[], cwd: string): string {
  return execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  }).trimEnd()
}

/** UTF-8 한글이 깨지지 않도록 OS별 클립보드 도구로 문자열을 복사한다. */
function copyToClipboard(text: string): boolean {
  if (process.platform === 'win32') {
    const res = spawnSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        '[Console]::InputEncoding = [System.Text.Encoding]::UTF8; $input | Out-String | Set-Clipboard',
      ],
      { input: text, encoding: 'utf8' },
    )
    return res.status === 0
  }
  if (process.platform === 'darwin') {
    const res = spawnSync('pbcopy', [], { input: text, encoding: 'utf8' })
    return res.status === 0
  }
  for (const cmd of ['wl-copy', 'xclip']) {
    const args = cmd === 'xclip' ? ['-selection', 'clipboard'] : []
    const res = spawnSync(cmd, args, { input: text, encoding: 'utf8' })
    if (res.status === 0) return true
  }
  return false
}

/** 기본 브라우저에서 Gemini 웹 앱을 연다. */
function openGeminiWebApp(): void {
  const url = 'https://gemini.google.com/app'
  if (process.platform === 'win32') {
    spawnSync('cmd', ['/c', 'start', '', url], { stdio: 'ignore' })
  } else if (process.platform === 'darwin') {
    spawnSync('open', [url], { stdio: 'ignore' })
  } else {
    spawnSync('xdg-open', [url], { stdio: 'ignore' })
  }
}

/**
 * Antigravity Neon 사용량 부족 또는 타 에이전트 앱 작업 시,
 * 사용자가 Gemini 앱(Neon)에 그대로 붙여 넣어 CampusPolio Draft PR 본문을 받아올 수 있는
 * 완성형 전달 프롬프트를 생성한다.
 */
function main(): void {
  const repoRoot = process.cwd()
  const opts = parseArgs(process.argv.slice(2))
  const report = collectPrMeta(repoRoot, opts.base, opts.issues, opts.refs)
  const templatePath = resolve(repoRoot, '.github/pull_request_template.md')
  const template = existsSync(templatePath) ? readFileSync(templatePath, 'utf8') : ''

  const commitLog = runGit(['log', '--oneline', '--no-decorate', `${report.baseRef}..HEAD`], repoRoot)
  const diffStat = runGit(['diff', '--stat', `${report.baseRef}...HEAD`], repoRoot)
  const rawDiff = runGit(
    ['diff', `${report.baseRef}...HEAD`, '--', '.', ':(exclude)package-lock.json'],
    repoRoot,
  )
  const diffSnippet =
    rawDiff.length > opts.maxDiffChars
      ? `${rawDiff.slice(0, opts.maxDiffChars)}\n... (${rawDiff.length - opts.maxDiffChars}자 생략)`
      : rawDiff

  const extraNotesParts: string[] = []
  if (opts.notes) extraNotesParts.push(opts.notes)
  if (opts.notesFile) {
    const absNotes = resolve(repoRoot, opts.notesFile)
    if (existsSync(absNotes)) extraNotesParts.push(readFileSync(absNotes, 'utf8').trim())
  }
  const evidenceText =
    opts.evidenceFile && existsSync(resolve(repoRoot, opts.evidenceFile))
      ? readFileSync(resolve(repoRoot, opts.evidenceFile), 'utf8').trim()
      : ''

  const metaTableOnly = formatPrMetaMarkdown(report).split('#### 감지된 관련 이슈·설계 문서')[0].trimEnd()

  const relatedRefsLines: string[] = []
  if (report.issueRefs.length > 0) relatedRefsLines.push(`- 이슈: ${report.issueRefs.join(', ')}`)
  if (report.docRefs.length > 0) relatedRefsLines.push(`- 설계 문서: ${report.docRefs.map((d) => `\`${d}\``).join(', ')}`)

  const prompt = [
    '아래 작업 근거를 바탕으로 CampusPolio(`Tim3208/CampusPolio_FE`) 저장소의 **GitHub Draft PR 본문**을 작성해줘.',
    '',
    '## 작성 규칙 (반드시 준수)',
    '1. **2층 구조(검수자 요약 최상단 + 기술 상세 접기):** 최상단 `0. 한눈에 보기 (검수자 요약)`과 `시각·동작 증빙`은 항상 펼치고, 개발자·AI 참고용 `1-6절 기술 상세`는 템플릿대로 `<details>` 태그 안에 접어 작성.',
    '2. **`0. 한눈에 보기` 일상어 원칙:** 0절에서는 코드·파일명·함수명·영문 개발 약어(`PATCH`, `DELETE`, `SSR`, `presigned`, `a11y`, `Mock` 등)를 쓰지 말고 사용자 화면·동작 기준으로 쉽게 서술(불가피하면 괄호로 쉬운 설명 병기). `머지 판단`에는 반드시 신호등(`🟢 바로 머지 가능` / `🟡 아래 주의점 확인 후 머지` / `🔴 보류 필요`)과 이유 1줄을 기재.',
    '3. **문체(압축 간결체·음슴체):** `~했습니다`, `~합니다` 같은 장황한 서술형을 쓰지 말고, `~함.`, `~됨.`, 명사형 종결로 최대한 간결·명확하게 작성.',
    '4. **공개 저장소 보안:** 이 저장소는 Public 저장소이므로 `.env.local` 값, OAuth 토큰, 세션 쿠키, 실제 학생 이메일·개인정보를 절대 본문에 적지 말 것.',
    '5. **정직성 및 검증 구분:** 제공된 근거에 없는 검사·실행 결과를 통과로 꾸며 쓰지 말 것. Mock/Storybook 검증과 실제 백엔드/OAuth/메일 서버 검증을 구분하고, 미실행 항목은 0절 `아직 못 확인한 것`과 6절 `미확인 항목`에 모두 명시.',
    '6. **형식 및 Markdown 렌더링 주의:** 바깥 설명이나 인사말 없이 GitHub PR 본문에 바로 붙여 넣을 **최종 마크다운 본문만** 출력. `<details>` 시작·끝 태그 안쪽에는 반드시 빈 줄을 1줄 두어 내부 표·제목·Mermaid가 정상 렌더링되게 할 것. 해당 없는 섹션은 `해당 없음` 한 줄.',
    '7. **물결표 주의:** 본문에서 물결표 취소선 오작동을 막기 위해 범위는 `-`로 표기(예: `3-5줄`, `1440px`).',
    '',
    '---',
    '',
    '## PR 템플릿',
    '```markdown',
    template.trim(),
    '```',
    '',
    '## 감지된 관련 이슈·설계 문서 (1절 참조)',
    relatedRefsLines.length > 0 ? relatedRefsLines.join('\n') : '(감지된 이슈·설계 문서 없음)',
    '',
    '## 자동 수집 지표 (5절에 그대로 삽입)',
    metaTableOnly,
    '',
    ...(extraNotesParts.length > 0 ? ['## 작업 에이전트 메모 (수용 기준·검증·결정 배경)', extraNotesParts.join('\n\n'), ''] : []),
    ...(evidenceText ? ['## 시각·동작 증빙 링크/로그 (최상단 시각·동작 증빙 섹션에 삽입)', evidenceText, ''] : []),
    '## 커밋 목록',
    '```text',
    commitLog || '(커밋 없음)',
    '```',
    '',
    '## 변경 통계',
    '```text',
    diffStat || '(변경 없음)',
    '```',
    '',
    '## 주요 Diff 발췌',
    '```diff',
    diffSnippet || '(diff 없음)',
    '```',
  ].join('\n')

  const absOut = resolve(repoRoot, opts.outPath)
  mkdirSync(dirname(absOut), { recursive: true })
  writeFileSync(absOut, prompt, 'utf8')

  let copied = false
  if (opts.copy) {
    copied = copyToClipboard(prompt)
  }
  if (opts.openGemini) {
    openGeminiWebApp()
  }

  console.log(`[pr:draft-prompt] Gemini 앱(Neon) 전달 문구 생성 완료 -> ${opts.outPath} (${prompt.length}자)`)
  if (opts.copy) {
    console.log(
      copied
        ? '[pr:draft-prompt] 클립보드 복사 완료 — Gemini 앱(Neon)에 그대로 Ctrl+V 하세요.'
        : '[pr:draft-prompt] 클립보드 복사 실패 — 저장된 파일을 열어 복사하세요.',
    )
  }
  if (opts.openGemini) {
    console.log('[pr:draft-prompt] 브라우저에서 https://gemini.google.com/app 을 열었습니다.')
  }
  console.log('[pr:draft-prompt] 답변을 복사한 뒤 아래 명령으로 PR 본문에 바로 반영할 수 있습니다:')
  console.log('  npm run pr:apply-body -- --pr <PR번호> --from-clipboard')
}

main()
