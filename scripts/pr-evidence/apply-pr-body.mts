import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

interface ApplyBodyOptions {
  prNumber?: string
  title?: string
  base: string
  fromClipboard: boolean
  filePath?: string
}

/** CLI 인자를 파싱해 PR 본문 반영 옵션을 반환한다. */
function parseArgs(argv: string[]): ApplyBodyOptions {
  const opts: ApplyBodyOptions = {
    base: 'main',
    fromClipboard: false,
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = argv[i + 1]
    if (arg === '--pr' && next) {
      if (!/^\d+$/.test(next)) throw new Error(`유효하지 않은 PR 번호입니다: ${next}`)
      opts.prNumber = next
      i += 1
    } else if (arg === '--title' && next) {
      opts.title = next
      i += 1
    } else if (arg === '--base' && next) {
      opts.base = next
      i += 1
    } else if (arg === '--from-clipboard') {
      opts.fromClipboard = true
    } else if (arg === '--file' && next) {
      opts.filePath = next
      i += 1
    }
  }
  return opts
}

/** OS별 클립보드 도구에서 UTF-8 텍스트를 읽는다. */
function readClipboard(): string {
  if (process.platform === 'win32') {
    const res = spawnSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-Clipboard -Raw',
      ],
      { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 },
    )
    if (res.error || res.status !== 0) {
      throw new Error(`클립보드 읽기 실패: ${res.error?.message ?? res.stderr}`)
    }
    return res.stdout
  }
  if (process.platform === 'darwin') {
    const res = spawnSync('pbpaste', [], { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 })
    if (res.error || res.status !== 0) throw new Error(`pbpaste 실패: ${res.error?.message ?? res.stderr}`)
    return res.stdout
  }
  for (const [cmd, args] of [
    ['wl-paste', []],
    ['xclip', ['-selection', 'clipboard', '-o']],
  ] as const) {
    const res = spawnSync(cmd, [...args], { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 })
    if (res.status === 0) return res.stdout
  }
  throw new Error('클립보드 읽기 도구를 찾을 수 없습니다. --file 옵션을 사용하세요.')
}

/** Gemini 앱(Neon) 답변 앞뒤에 우연히 붙은 바깥 markdown 코드 울타리가 있으면 벗긴다. */
function stripOuterMarkdownFence(raw: string): string {
  const trimmed = raw.trim()
  const match = trimmed.match(/^```(?:markdown|md)?\r?\n([\s\S]*?)\r?\n```$/)
  return match ? match[1].trim() : trimmed
}

/**
 * Gemini 앱(Neon)에서 받아 복사한 PR 본문을 기존 Draft PR에 반영하거나 새 Draft PR을 생성한다.
 */
function main(): void {
  const repoRoot = process.cwd()
  const opts = parseArgs(process.argv.slice(2))

  let rawBody: string
  if (opts.filePath) {
    const abs = resolve(repoRoot, opts.filePath)
    if (!existsSync(abs)) throw new Error(`본문 파일을 찾을 수 없습니다: ${opts.filePath}`)
    rawBody = readFileSync(abs, 'utf8')
  } else if (opts.fromClipboard) {
    rawBody = readClipboard()
  } else {
    throw new Error('--from-clipboard 또는 --file <경로> 중 하나를 지정해야 합니다.')
  }

  const body = stripOuterMarkdownFence(rawBody)
  if (body.length < 40) {
    throw new Error('PR 본문이 너무 짧습니다. 클립보드나 파일 내용을 확인하세요.')
  }

  if (opts.prNumber) {
    const res = spawnSync('gh', ['pr', 'edit', opts.prNumber, '--body-file', '-'], {
      cwd: repoRoot,
      input: body,
      encoding: 'utf8',
    })
    if (res.error || res.status !== 0) {
      throw new Error(`gh pr edit 실패: ${res.error?.message ?? (res.stderr || res.stdout)}`)
    }
    console.log(`[pr:apply-body] PR #${opts.prNumber} 본문 갱신 완료.`)
    if (res.stdout.trim()) console.log(res.stdout.trim())
    return
  }

  if (!opts.title) {
    throw new Error('새 Draft PR을 만들 때는 --title "<제목>"을 함께 지정해야 합니다.')
  }

  const res = spawnSync('gh', ['pr', 'create', '--draft', '--base', opts.base, '--title', opts.title, '--body-file', '-'], {
    cwd: repoRoot,
    input: body,
    encoding: 'utf8',
  })
  if (res.error || res.status !== 0) {
    throw new Error(`gh pr create 실패: ${res.error?.message ?? (res.stderr || res.stdout)}`)
  }
  console.log('[pr:apply-body] Draft PR 생성 완료.')
  if (res.stdout.trim()) console.log(res.stdout.trim())
}

main()
