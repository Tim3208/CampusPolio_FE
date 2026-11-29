import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { collectPrMeta, formatPrMetaMarkdown } from './collect-meta.mts'

type AuditEngine = 'print' | 'claude' | 'codex' | 'auto'

interface AuditOptions {
  base?: string
  engine: AuditEngine
  model?: string
  effort: string
  prNumber?: string
  outPath?: string
  maxDiffChars: number
}

/** CLI 인자에 허용되지 않은 셸 메타문자가 없는지 검사한다. */
function assertSafeCliToken(flag: string, value: string): string {
  if (!/^[a-zA-Z0-9._:/-]+$/.test(value)) {
    throw new Error(`${flag} 인자에 허용되지 않은 문자가 포함되어 있습니다: "${value}"`)
  }
  return value
}

/** CLI 인자를 파싱해 독립 Diff 감사 옵션을 반환한다. */
function parseArgs(argv: string[]): AuditOptions {
  const opts: AuditOptions = {
    engine: 'print',
    effort: 'high',
    maxDiffChars: 60_000,
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = argv[i + 1]
    if (arg === '--base' && next) {
      opts.base = next
      i += 1
    } else if (arg === '--engine' && next && ['print', 'claude', 'codex', 'auto'].includes(next)) {
      opts.engine = next as AuditEngine
      i += 1
    } else if (arg === '--model' && next) {
      opts.model = assertSafeCliToken('--model', next)
      i += 1
    } else if (arg === '--effort' && next) {
      opts.effort = assertSafeCliToken('--effort', next)
      i += 1
    } else if (arg === '--pr' && next) {
      opts.prNumber = assertSafeCliToken('--pr', next)
      i += 1
    } else if (arg === '--out' && next) {
      opts.outPath = next
      i += 1
    } else if (arg === '--max-diff-chars' && next) {
      const n = Number.parseInt(next, 10)
      if (Number.isFinite(n) && n >= 4000) opts.maxDiffChars = n
      i += 1
    }
  }
  return opts
}

/** 로컬 PATH에 지정한 CLI 실행 파일이 있는지 확인한다. */
function commandExists(cmd: string): boolean {
  const checker = process.platform === 'win32' ? 'where' : 'which'
  const res = spawnSync(checker, [cmd], { stdio: 'ignore' })
  return res.status === 0
}

/** `auto` 모드일 때 사용 가능한 감사 엔진(`claude` -> `codex` -> `print`)을 선택한다. */
function resolveEngine(requested: AuditEngine): Exclude<AuditEngine, 'auto'> {
  if (requested !== 'auto') return requested
  if (commandExists('claude')) return 'claude'
  if (commandExists('codex')) return 'codex'
  return 'print'
}

/**
 * 기준 브랜치 대비 변경된 diff를 최대 글자 수 안에서 조립한다.
 * 위험 경로 파일을 먼저 배치해 큰 PR에서도 핵심 diff가 잘리지 않게 한다.
 */
function buildDiffBundle(repoRoot: string, baseRef: string, riskPaths: string[], maxChars: number): string {
  const stat = execFileSync('git', ['diff', '--stat', `${baseRef}...HEAD`], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  }).trimEnd()

  const orderedDiffParts: string[] = []
  let usedChars = 0

  const appendDiff = (title: string, args: string[]) => {
    const chunk = execFileSync('git', args, {
      cwd: repoRoot,
      encoding: 'utf8',
      maxBuffer: 25 * 1024 * 1024,
    }).trimEnd()
    if (!chunk) return
    const remaining = maxChars - usedChars
    if (remaining <= 0) return
    const slice =
      chunk.length > remaining
        ? `${chunk.slice(0, remaining)}\n... (길이 제한으로 ${chunk.length - remaining}자 생략 — 읽기 도구로 파일 직접 확인)`
        : chunk
    orderedDiffParts.push(`### ${title}\n\`\`\`diff\n${slice}\n\`\`\``)
    usedChars += slice.length
  }

  if (riskPaths.length > 0) {
    appendDiff('위험 경로 우선 Diff', ['diff', `${baseRef}...HEAD`, '--', ...riskPaths])
  }

  const excludeArgs = riskPaths.map((p) => `:(exclude)${p}`)
  appendDiff('기타 변경 Diff', ['diff', `${baseRef}...HEAD`, '--', '.', ':(exclude)package-lock.json', ...excludeArgs])

  return `## 변경 통계\n\`\`\`\n${stat}\n\`\`\`\n\n${orderedDiffParts.join('\n\n')}`
}

/** Claude CLI를 읽기 전용 도구로 실행해 독립 감사를 수행한다. */
function runClaudeAudit(prompt: string, opts: AuditOptions, repoRoot: string): string {
  const args = [
    '-p',
    '--no-session-persistence',
    '--tools',
    'Read,Glob,Grep',
    '--allowedTools',
    'Read,Glob,Grep',
    '--permission-prompts',
    'none',
    '--effort',
    opts.effort,
  ]
  if (opts.model) {
    args.push('--model', opts.model)
  }

  const res = spawnSync('claude', args, {
    cwd: repoRoot,
    input: prompt,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  })
  if (res.error || res.status !== 0) {
    const detail = res.error?.message ?? (res.stderr || res.stdout)
    throw new Error(`claude 실행 실패 (code=${String(res.status)}): ${detail}`)
  }
  return res.stdout.trim()
}

/** Codex CLI를 읽기 전용 샌드박스로 실행해 독립 감사를 수행한다. */
function runCodexAudit(prompt: string, opts: AuditOptions, repoRoot: string): string {
  const args = ['exec', '--sandbox', 'read-only']
  if (opts.model) {
    args.push('-m', opts.model)
  }
  if (opts.effort) {
    args.push('-c', `model_reasoning_effort="${opts.effort}"`)
  }
  args.push('-')

  const cmd = process.platform === 'win32' ? 'codex.cmd' : 'codex'
  const res = spawnSync(cmd, args, {
    cwd: repoRoot,
    input: prompt,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
    shell: process.platform === 'win32',
  })
  if (res.error || res.status !== 0) {
    const detail = res.error?.message ?? (res.stderr || res.stdout)
    throw new Error(`codex 실행 실패 (code=${String(res.status)}): ${detail}`)
  }
  return res.stdout.trim()
}

/** 감사 결과를 대상 GitHub PR의 코멘트로 등록한다. */
function postPrComment(prNumber: string, body: string, repoRoot: string): void {
  const res = spawnSync('gh', ['pr', 'comment', prNumber, '--body-file', '-'], {
    cwd: repoRoot,
    input: body,
    encoding: 'utf8',
  })
  if (res.error || res.status !== 0) {
    const detail = res.error?.message ?? (res.stderr || res.stdout)
    throw new Error(`gh pr comment 실패: ${detail}`)
  }
}

/** 위험 경로 및 Diff 묶음을 조립해 독립 읽기 전용 감사를 실행하거나 프롬프트를 출력한다. */
function main(): void {
  const repoRoot = process.cwd()
  const opts = parseArgs(process.argv.slice(2))
  const report = collectPrMeta(repoRoot, opts.base)
  const checklistPath = resolve(repoRoot, 'scripts/pr-evidence/diff-audit-prompt.md')
  const checklist = readFileSync(checklistPath, 'utf8')
  const metaMarkdown = formatPrMetaMarkdown(report)
  const uniqueRiskPaths = [...new Set(report.classification.riskHits.map((r) => r.path))]
  const diffBundle = buildDiffBundle(repoRoot, report.baseRef, uniqueRiskPaths, opts.maxDiffChars)

  const prompt = [
    checklist.trim(),
    '',
    '---',
    '',
    metaMarkdown,
    '',
    diffBundle,
  ].join('\n')

  const engine = resolveEngine(opts.engine)
  let output: string

  if (engine === 'print') {
    output = prompt
  } else if (engine === 'claude') {
    const raw = runClaudeAudit(prompt, opts, repoRoot)
    const label = opts.model ? `claude (${opts.model}, effort=${opts.effort})` : `claude (effort=${opts.effort})`
    output = `<!-- independent-diff-audit: ${label} -->\n${raw}\n\n_감사 실행기: \`${label}\` (read-only)_`
  } else {
    const raw = runCodexAudit(prompt, opts, repoRoot)
    const label = opts.model ? `codex (${opts.model}, effort=${opts.effort})` : `codex (effort=${opts.effort})`
    output = `<!-- independent-diff-audit: ${label} -->\n${raw}\n\n_감사 실행기: \`${label}\` (read-only)_`
  }

  if (opts.outPath) {
    const fullOut = resolve(repoRoot, opts.outPath)
    mkdirSync(dirname(fullOut), { recursive: true })
    writeFileSync(fullOut, output, 'utf8')
    console.error(`[pr:audit] 저장 완료: ${opts.outPath}`)
  }

  if (opts.prNumber && engine !== 'print') {
    postPrComment(opts.prNumber, output, repoRoot)
    console.error(`[pr:audit] PR #${opts.prNumber}에 감사 코멘트를 등록했습니다.`)
  } else if (opts.prNumber && engine === 'print') {
    console.error('[pr:audit] --engine print 모드에서는 PR 코멘트를 등록하지 않습니다.')
  }

  console.log(output)
}

main()
