import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { isBlockedEvidenceFile, scanEvidenceContentForSecrets } from './risk-paths.mts'

const EVIDENCE_BRANCH = 'pr-evidence'
const MAX_FILE_BYTES = 15 * 1024 * 1024
const MAX_TEXT_SCAN_BYTES = 512 * 1024

interface UploadOptions {
  dir: string
  key?: string
  prNumber?: number
  dryRun: boolean
}

/**
 * 증빙 폴더 키가 경로 탈출(`..`), 숨김 디렉터리(`.git`), 특수문자를 포함하지 않는
 * 단일 하위 폴더명인지 검증한다.
 */
function assertSafeFolderKey(raw: string): string {
  const trimmed = raw.trim()
  if (
    !trimmed ||
    trimmed === '.' ||
    trimmed === '..' ||
    trimmed === '.git' ||
    trimmed.startsWith('.') ||
    trimmed.includes('..') ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(trimmed)
  ) {
    throw new Error(`안전하지 않은 증빙 폴더 키입니다: "${raw}" (영문·숫자로 시작하는 단일 폴더명만 허용)`)
  }
  return trimmed
}

/** CLI 인자를 파싱해 업로드 옵션을 반환한다. */
function parseArgs(argv: string[]): UploadOptions {
  let dir = '.pr-evidence-tmp/latest'
  let key: string | undefined
  let prNumber: number | undefined
  let dryRun = false

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = argv[i + 1]
    if (arg === '--dir' && next) {
      dir = next
      i += 1
    } else if (arg === '--key' && next) {
      key = assertSafeFolderKey(next)
      i += 1
    } else if (arg === '--pr' && next) {
      const n = Number.parseInt(next, 10)
      if (Number.isFinite(n) && n > 0) prNumber = n
      i += 1
    } else if (arg === '--dry-run') {
      dryRun = true
    }
  }
  return { dir, key, prNumber, dryRun }
}

/** Git 명령을 실행해 UTF-8 문자열을 반환한다. */
function runGit(args: string[], cwd: string): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  }).trimEnd()
}

/** `origin` 원격 URL에서 `owner/repo` 형식의 GitHub 저장소 슬러그를 추출한다. */
function resolveGitHubRepoSlug(repoRoot: string): string {
  const remoteUrl = runGit(['remote', 'get-url', 'origin'], repoRoot)
  const httpsMatch = remoteUrl.match(/github\.com[/:]([^/]+\/[^/.]+?)(?:\.git)?$/)
  if (!httpsMatch) {
    throw new Error(`origin 원격 URL에서 GitHub 저장소 경로를 추출할 수 없습니다: ${remoteUrl}`)
  }
  return httpsMatch[1]
}

/** 대상 디렉터리의 파일이 크기·확장자·민감정보 검사 기준을 모두 통과하는지 검증하고 목록을 반환한다. */
function collectSafeFiles(dirAbs: string): string[] {
  if (!existsSync(dirAbs)) {
    throw new Error(`증빙 폴더가 존재하지 않습니다: ${dirAbs}`)
  }
  const entries = readdirSync(dirAbs)
  const files: string[] = []
  for (const name of entries) {
    const full = join(dirAbs, name)
    const st = statSync(full)
    if (!st.isFile()) continue
    const blockedReason = isBlockedEvidenceFile(full)
    if (blockedReason) {
      throw new Error(`증빙 업로드 차단: ${name} (${blockedReason})`)
    }
    if (st.size > MAX_FILE_BYTES) {
      throw new Error(`증빙 파일 크기 초과 (최대 15MB): ${name} (${(st.size / (1024 * 1024)).toFixed(1)}MB)`)
    }
    if (/\.(txt|log|md|json)$/i.test(name)) {
      if (st.size > MAX_TEXT_SCAN_BYTES) {
        throw new Error(
          `텍스트·JSON 증빙 크기 초과 (민감 정보 검사 상한 512KB): ${name} (${Math.ceil(st.size / 1024)}KB)`,
        )
      }
      const text = readFileSync(full, 'utf8')
      const secretHit = scanEvidenceContentForSecrets(text)
      if (secretHit) {
        throw new Error(`증빙 업로드 차단: ${name} 본문에서 민감 정보 감지 (${secretHit})`)
      }
    }
    files.push(name)
  }
  if (files.length === 0) {
    throw new Error(`업로드할 증빙 파일이 없습니다: ${dirAbs}`)
  }
  return files.sort()
}

/** 원격 저장소에 지정한 브랜치가 존재하는지 확인한다. */
function remoteBranchExists(repoRoot: string, branch: string): boolean {
  const out = runGit(['ls-remote', '--heads', 'origin', branch], repoRoot)
  return out.trim().length > 0
}

/** 업로드된 증빙 파일들을 PR 본문에 바로 붙일 수 있는 마크다운 링크로 조립한다. */
function formatMarkdownLinks(repoSlug: string, folderKey: string, files: string[]): string {
  const lines: string[] = []
  const mediaFiles = files.filter((f) => f !== 'meta.json' && f !== 'capture-summary.json')

  for (const file of mediaFiles) {
    const url = `https://github.com/${repoSlug}/blob/${EVIDENCE_BRANCH}/${folderKey}/${encodeURIComponent(file)}?raw=true`
    if (/\.(png|jpe?g|webp|gif)$/i.test(file)) {
      lines.push(`#### ${file}`)
      lines.push(`![${file}](${url})`)
      lines.push('')
    } else {
      const viewUrl = `https://github.com/${repoSlug}/blob/${EVIDENCE_BRANCH}/${folderKey}/${encodeURIComponent(file)}`
      lines.push(`- [${file}](${viewUrl})`)
    }
  }
  return lines.join('\n')
}

/**
 * 로컬 임시 폴더의 PR 증빙 파일들을 분리 orphan 브랜치(`pr-evidence`)에 업로드하고
 * PR 본문에 바로 붙일 수 있는 GitHub 마크다운 링크를 출력한다.
 */
function main(): void {
  const repoRoot = process.cwd()
  const opts = parseArgs(process.argv.slice(2))
  const currentBranch = runGit(['rev-parse', '--abbrev-ref', 'HEAD'], repoRoot)
  const fallbackSlug = currentBranch.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'branch'
  const folderKey = assertSafeFolderKey(
    opts.key ?? (opts.prNumber ? `pr-${opts.prNumber}` : fallbackSlug),
  )

  const absDir = resolve(repoRoot, opts.dir)
  const files = collectSafeFiles(absDir)
  const repoSlug = resolveGitHubRepoSlug(repoRoot)

  if (opts.dryRun) {
    console.log(`[pr:evidence:upload] dry-run 완료: ${folderKey} (${files.length}개 파일)`)
    console.log(formatMarkdownLinks(repoSlug, folderKey, files))
    return
  }

  const worktreeDir = resolve(repoRoot, '.pr-evidence-tmp', `_upload-wt-${Date.now()}`)
  mkdirSync(resolve(repoRoot, '.pr-evidence-tmp'), { recursive: true })

  try {
    const hasRemote = remoteBranchExists(repoRoot, EVIDENCE_BRANCH)
    if (hasRemote) {
      runGit(['fetch', 'origin', `${EVIDENCE_BRANCH}:refs/remotes/origin/${EVIDENCE_BRANCH}`], repoRoot)
      runGit(['worktree', 'add', '--detach', worktreeDir, `origin/${EVIDENCE_BRANCH}`], repoRoot)
      runGit(['checkout', '-B', EVIDENCE_BRANCH], worktreeDir)
    } else {
      runGit(['worktree', 'add', '--detach', worktreeDir], repoRoot)
      runGit(['checkout', '--orphan', EVIDENCE_BRANCH], worktreeDir)
      runGit(['rm', '-rf', '--ignore-unmatch', '.'], worktreeDir)
      writeFileSync(
        join(worktreeDir, 'README.md'),
        [
          '# CampusPolio PR Evidence Branch',
          '',
          '이 브랜치는 `Tim3208` Draft PR 검수용 스크린샷·영상 증빙만 보관하는 분리(orphan) 브랜치입니다.',
          '- `main` 이력과 분리되어 있으며 `.github/workflows/pr-evidence-prune.yml`이 오래된 종료 PR 폴더를 자동 정리·압축합니다.',
          '- 이 저장소는 공개(Public) 저장소입니다. `.env.local` 값, OAuth 토큰, 세션 쿠키, 실제 학생 이메일·개인정보가 담긴 화면이나 로그는 절대 업로드하지 않습니다.',
        ].join('\n'),
        'utf8',
      )
    }

    const targetFolder = resolve(worktreeDir, folderKey)
    if (dirname(targetFolder) !== resolve(worktreeDir)) {
      throw new Error(`증빙 대상 경로가 worktree 경계를 벗어났습니다: ${folderKey}`)
    }
    if (existsSync(targetFolder)) {
      rmSync(targetFolder, { recursive: true, force: true })
    }
    mkdirSync(targetFolder, { recursive: true })

    for (const file of files) {
      copyFileSync(join(absDir, file), join(targetFolder, file))
    }

    writeFileSync(
      join(targetFolder, 'meta.json'),
      JSON.stringify(
        {
          folderKey,
          prNumber: opts.prNumber ?? null,
          branch: currentBranch,
          updatedAt: new Date().toISOString(),
          files,
        },
        null,
        2,
      ),
      'utf8',
    )

    runGit(['add', '-A'], worktreeDir)
    const status = runGit(['status', '--porcelain'], worktreeDir)
    if (status.trim().length > 0) {
      runGit(['commit', '-m', `chore(pr-evidence): update ${folderKey}`], worktreeDir)
      runGit(['push', 'origin', `HEAD:refs/heads/${EVIDENCE_BRANCH}`], worktreeDir)
      console.error(`[pr:evidence:upload] 업로드 완료: origin/${EVIDENCE_BRANCH}/${folderKey}`)
    } else {
      console.error(`[pr:evidence:upload] 변경 없음: ${folderKey}`)
    }

    console.log(formatMarkdownLinks(repoSlug, folderKey, files))
  } finally {
    try {
      runGit(['worktree', 'remove', '--force', worktreeDir], repoRoot)
    } catch {
      rmSync(worktreeDir, { recursive: true, force: true })
    }
  }
}

main()
