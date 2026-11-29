import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

const EVIDENCE_BRANCH = 'pr-evidence'

interface PruneOptions {
  retentionDays: number
  maxFolders: number
  compact: boolean
  dryRun: boolean
}

interface FolderMeta {
  folderKey: string
  prNumber: number | null
  updatedAt: string | null
}

interface PrStateInfo {
  state: 'OPEN' | 'CLOSED' | 'MERGED' | 'UNLINKED' | 'UNKNOWN'
  closedAt: string | null
}

/** CLI 인자를 파싱해 증빙 정리 옵션을 반환한다. */
function parseArgs(argv: string[]): PruneOptions {
  let retentionDays = 14
  let maxFolders = 30
  let compact = false
  let dryRun = false

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = argv[i + 1]
    if (arg === '--retention-days' && next) {
      const n = Number.parseInt(next, 10)
      if (Number.isFinite(n) && n >= 0) retentionDays = n
      i += 1
    } else if (arg === '--max-folders' && next) {
      const n = Number.parseInt(next, 10)
      if (Number.isFinite(n) && n >= 1) maxFolders = n
      i += 1
    } else if (arg === '--compact') {
      compact = true
    } else if (arg === '--dry-run') {
      dryRun = true
    }
  }
  return { retentionDays, maxFolders, compact, dryRun }
}

/** Git 명령을 실행해 UTF-8 문자열을 반환한다. */
function runGit(args: string[], cwd: string): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  }).trimEnd()
}

/** 원격 저장소에 지정한 브랜치가 존재하는지 확인한다. */
function remoteBranchExists(repoRoot: string, branch: string): boolean {
  const out = runGit(['ls-remote', '--heads', 'origin', branch], repoRoot)
  return out.trim().length > 0
}

/** 증빙 폴더의 `meta.json` 또는 폴더명·git 이력에서 PR 번호와 갱신 시각을 읽는다. */
function readFolderMeta(worktreeDir: string, folderName: string): FolderMeta {
  const prMatch = folderName.match(/^pr-(\d+)$/)
  let prNumber = prMatch ? Number.parseInt(prMatch[1], 10) : null
  let updatedAt: string | null = null

  const metaPath = join(worktreeDir, folderName, 'meta.json')
  if (existsSync(metaPath)) {
    try {
      const parsed = JSON.parse(readFileSync(metaPath, 'utf8')) as Record<string, unknown>
      if (typeof parsed.prNumber === 'number' && parsed.prNumber > 0) {
        prNumber = parsed.prNumber
      }
      if (typeof parsed.updatedAt === 'string') {
        updatedAt = parsed.updatedAt
      }
    } catch {
      // 손상된 meta.json은 폴더명과 git 이력 시각으로 폴백한다.
    }
  }

  if (!updatedAt) {
    try {
      const iso = runGit(['log', '-1', '--format=%cI', '--', folderName], worktreeDir)
      if (iso) updatedAt = iso
    } catch {
      updatedAt = null
    }
  }

  return { folderKey: folderName, prNumber, updatedAt }
}

/** GitHub REST API 또는 `gh` CLI로 대상 PR의 현재 상태(OPEN/MERGED/CLOSED)를 조회한다. */
async function fetchPrState(prNumber: number, repoRoot: string): Promise<PrStateInfo> {
  const token = process.env.GITHUB_TOKEN
  const repoSlug = process.env.GITHUB_REPOSITORY

  if (token && repoSlug) {
    const res = await globalThis.fetch(`https://api.github.com/repos/${repoSlug}/pulls/${prNumber}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    })
    if (!res.ok) {
      // 조회 오류 시 오삭제 방지를 위해 UNKNOWN으로 보존한다.
      return { state: 'UNKNOWN', closedAt: null }
    }
    const data = (await res.json()) as { state?: string; merged_at?: string | null; closed_at?: string | null }
    if (data.state === 'open') return { state: 'OPEN', closedAt: null }
    if (data.merged_at) return { state: 'MERGED', closedAt: data.merged_at }
    return { state: 'CLOSED', closedAt: data.closed_at ?? null }
  }

  try {
    const raw = execFileSync(
      'gh',
      ['pr', 'view', String(prNumber), '--json', 'state,closedAt,mergedAt'],
      { cwd: repoRoot, encoding: 'utf8' },
    )
    const parsed = JSON.parse(raw) as { state?: string; closedAt?: string | null; mergedAt?: string | null }
    const state =
      parsed.state === 'OPEN' || parsed.state === 'MERGED' || parsed.state === 'CLOSED'
        ? parsed.state
        : 'UNKNOWN'
    return { state, closedAt: parsed.mergedAt ?? parsed.closedAt ?? null }
  } catch {
    return { state: 'UNKNOWN', closedAt: null }
  }
}

/**
 * `pr-evidence` 브랜치에서 종료 후 보관 기간이 지난 PR 증빙 폴더와 상한 초과 폴더를 정리한다.
 * `--compact` 옵션을 켜면 남은 증빙만 담은 단일 orphan 커밋으로 재작성해 삭제된 바이너리 blob 용량을 회수한다.
 */
async function main(): Promise<void> {
  const repoRoot = process.cwd()
  const opts = parseArgs(process.argv.slice(2))

  if (!remoteBranchExists(repoRoot, EVIDENCE_BRANCH)) {
    console.log(`[pr:evidence:prune] 원격에 ${EVIDENCE_BRANCH} 브랜치가 아직 없어 정리할 대상이 없습니다.`)
    return
  }

  const worktreeDir = resolve(repoRoot, '.pr-evidence-tmp', `_prune-wt-${Date.now()}`)
  mkdirSync(resolve(repoRoot, '.pr-evidence-tmp'), { recursive: true })

  try {
    runGit(['fetch', 'origin', `${EVIDENCE_BRANCH}:refs/remotes/origin/${EVIDENCE_BRANCH}`], repoRoot)
    const beforeSha = runGit(['rev-parse', `origin/${EVIDENCE_BRANCH}`], repoRoot)
    runGit(['worktree', 'add', '--detach', worktreeDir, `origin/${EVIDENCE_BRANCH}`], repoRoot)
    runGit(['checkout', '-B', EVIDENCE_BRANCH], worktreeDir)

    const entries = readdirSync(worktreeDir).filter((name) => {
      if (name === '.git') return false
      return statSync(join(worktreeDir, name)).isDirectory()
    })

    const nowMs = Date.now()
    const retentionMs = opts.retentionDays * 24 * 60 * 60 * 1000

    interface Candidate {
      meta: FolderMeta
      prState: PrStateInfo
      referenceMs: number
      removeReason: string | null
    }

    const candidates: Candidate[] = []
    for (const folderName of entries) {
      const meta = readFolderMeta(worktreeDir, folderName)
      const prState: PrStateInfo = meta.prNumber
        ? await fetchPrState(meta.prNumber, repoRoot)
        : { state: 'UNLINKED', closedAt: meta.updatedAt }

      const refIso = prState.closedAt ?? meta.updatedAt
      const parsedMs = refIso ? Date.parse(refIso) : Number.NaN
      const referenceMs = Number.isFinite(parsedMs) ? parsedMs : 0
      let removeReason: string | null = null

      if (prState.state === 'OPEN' || prState.state === 'UNKNOWN') {
        removeReason = null
      } else if (
        prState.state === 'MERGED' ||
        prState.state === 'CLOSED' ||
        prState.state === 'UNLINKED'
      ) {
        if (referenceMs > 0 && nowMs - referenceMs >= retentionMs) {
          const days = Math.floor((nowMs - referenceMs) / (24 * 60 * 60 * 1000))
          removeReason = `${prState.state} 후 ${days}일 경과 (기준 ${opts.retentionDays}일)`
        }
      }

      candidates.push({ meta, prState, referenceMs, removeReason })
    }

    const kept = candidates.filter((c) => c.removeReason === null)
    if (kept.length > opts.maxFolders) {
      const removableOverflow = kept
        .filter((c) => c.prState.state === 'MERGED' || c.prState.state === 'CLOSED')
        .sort((a, b) => a.referenceMs - b.referenceMs)

      let overflowCount = kept.length - opts.maxFolders
      for (const item of removableOverflow) {
        if (overflowCount <= 0) break
        item.removeReason = `보관 상한 ${opts.maxFolders}개 초과 (오래된 종료 PR 우선 정리)`
        overflowCount -= 1
      }
    }

    const toRemove = candidates.filter((c) => c.removeReason !== null)
    const remaining = candidates.filter((c) => c.removeReason === null)

    console.log(
      `[pr:evidence:prune] 스캔 ${candidates.length}개 / 삭제 예정 ${toRemove.length}개 / 유지 ${remaining.length}개`,
    )
    for (const item of toRemove) {
      console.log(`  - [삭제] ${item.meta.folderKey}: ${item.removeReason}`)
    }

    if (opts.dryRun) {
      console.log('[pr:evidence:prune] dry-run 모드이므로 변경을 적용하지 않았습니다.')
      return
    }

    const commitCount = Number.parseInt(runGit(['rev-list', '--count', 'HEAD'], worktreeDir), 10) || 1
    const shouldCompactOnly = toRemove.length === 0 && opts.compact && commitCount > 20

    if (toRemove.length === 0 && !shouldCompactOnly) {
      console.log('[pr:evidence:prune] 삭제할 폴더가 없습니다.')
      return
    }

    for (const item of toRemove) {
      rmSync(join(worktreeDir, item.meta.folderKey), { recursive: true, force: true })
    }

    if (opts.compact || commitCount > 20) {
      // 삭제된 이미지·영상의 git blob이 누적되지 않도록 남은 증빙만 단일 orphan 루트 커밋으로 재작성한다.
      runGit(['checkout', '--orphan', `${EVIDENCE_BRANCH}-compact`], worktreeDir)
      runGit(['add', '-A'], worktreeDir)
      runGit(
        ['commit', '-m', `chore(pr-evidence): prune ${toRemove.length} folders and compact history`],
        worktreeDir,
      )
      runGit(['branch', '-f', EVIDENCE_BRANCH, 'HEAD'], worktreeDir)
      runGit(['checkout', EVIDENCE_BRANCH], worktreeDir)
      runGit(['branch', '-D', `${EVIDENCE_BRANCH}-compact`], worktreeDir)
      runGit(
        ['push', `--force-with-lease=refs/heads/${EVIDENCE_BRANCH}:${beforeSha}`, 'origin', `HEAD:refs/heads/${EVIDENCE_BRANCH}`],
        worktreeDir,
      )
      console.log(`[pr:evidence:prune] 정리 및 히스토리 압축 push 완료 (${toRemove.length}개 삭제)`)
    } else {
      runGit(['add', '-A'], worktreeDir)
      runGit(['commit', '-m', `chore(pr-evidence): prune ${toRemove.length} folders`], worktreeDir)
      runGit(['push', 'origin', `HEAD:refs/heads/${EVIDENCE_BRANCH}`], worktreeDir)
      console.log(`[pr:evidence:prune] 정리 push 완료 (${toRemove.length}개 삭제)`)
    }
  } finally {
    try {
      runGit(['worktree', 'remove', '--force', worktreeDir], repoRoot)
    } catch {
      rmSync(worktreeDir, { recursive: true, force: true })
    }
  }
}

await main()
