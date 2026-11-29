import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright'
import type { Browser, BrowserContextOptions, Page } from 'playwright'

interface ViewportSpec {
  key: string
  width: number
  height: number
}

interface ScenarioStep {
  action: 'goto' | 'wait' | 'click' | 'fill' | 'shot'
  target?: string
  value?: string
  ms?: number
  name?: string
  fullPage?: boolean
}

interface CaptureOptions {
  baseUrl: string
  routes: string[]
  label: string
  outDir: string
  viewports: ViewportSpec[]
  waitMs: number
  fullPage: boolean
  recordVideo: boolean
  scenarioPath?: string
  channel?: 'chrome' | 'msedge'
  allowRemote: boolean
}

const PRESET_VIEWPORTS: Record<string, ViewportSpec> = {
  desktop: { key: 'pc-1440', width: 1440, height: 900 },
  mobile: { key: 'mobile-390', width: 390, height: 844 },
}

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

/** CLI 인자를 파싱해 UI 증빙 촬영 옵션을 반환한다. */
function parseArgs(argv: string[]): CaptureOptions {
  let baseUrl = 'http://127.0.0.1:3000'
  let routes = ['/']
  let label = 'to-be'
  let outDir = '.pr-evidence-tmp/latest'
  let viewportKeys = ['desktop', 'mobile']
  let waitMs = 900
  let fullPage = false
  let recordVideo = false
  let scenarioPath: string | undefined
  let channel: 'chrome' | 'msedge' | undefined
  let allowRemote = false

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = argv[i + 1]
    if (arg === '--url' && next) {
      baseUrl = next
      i += 1
    } else if (arg === '--routes' && next) {
      routes = next
        .split(',')
        .map((r) => r.trim())
        .filter(Boolean)
      i += 1
    } else if (arg === '--label' && next) {
      label = next.replace(/[^a-zA-Z0-9_-]/g, '-')
      i += 1
    } else if (arg === '--out' && next) {
      outDir = next
      i += 1
    } else if (arg === '--viewports' && next) {
      viewportKeys = next
        .split(',')
        .map((v) => v.trim())
        .filter((v) => v in PRESET_VIEWPORTS)
      i += 1
    } else if (arg === '--wait-ms' && next) {
      const parsed = Number.parseInt(next, 10)
      if (Number.isFinite(parsed) && parsed >= 0) waitMs = parsed
      i += 1
    } else if (arg === '--full-page') {
      fullPage = true
    } else if (arg === '--video') {
      recordVideo = true
    } else if (arg === '--scenario' && next) {
      scenarioPath = next
      i += 1
    } else if (arg === '--channel' && (next === 'chrome' || next === 'msedge')) {
      channel = next
      i += 1
    } else if (arg === '--allow-remote') {
      allowRemote = true
    }
  }

  const viewports = (viewportKeys.length > 0 ? viewportKeys : ['desktop']).map((k) => PRESET_VIEWPORTS[k])
  return {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    routes,
    label,
    outDir,
    viewports,
    waitMs,
    fullPage,
    recordVideo,
    scenarioPath,
    channel,
    allowRemote,
  }
}

/** 라우트 경로를 안전한 파일명 슬러그로 변환한다. */
function sanitizeRouteSlug(route: string): string {
  const cleaned = route.replace(/^\/+/, '').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')
  return cleaned || 'home'
}

/**
 * 시스템 Chrome/Edge를 우선 시도하고, 사용할 수 없으면 설치된 Playwright Chromium으로 실행한다.
 */
async function launchBrowser(preferred?: 'chrome' | 'msedge'): Promise<Browser> {
  const channels: Array<'chrome' | 'msedge'> = preferred
    ? [preferred, preferred === 'chrome' ? 'msedge' : 'chrome']
    : ['chrome', 'msedge']

  for (const ch of channels) {
    try {
      return await chromium.launch({ channel: ch, headless: true })
    } catch {
      // 다음 채널 또는 Playwright 내장 Chromium으로 폴백한다.
    }
  }

  try {
    return await chromium.launch({ headless: true })
  } catch (error) {
    throw new Error(
      `브라우저 실행에 실패했습니다. Chrome/Edge 설치 또는 \`npm exec -- playwright install chromium\`을 확인하세요. (${String(error)})`,
    )
  }
}

/** Public 저장소용 증빙 촬영 대상 URL이 안전한지 검사한다. */
function assertSafeCaptureTarget(url: string, allowRemote: boolean): void {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error(`유효하지 않은 촬영 URL입니다: ${url}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`허용되지 않은 URL 스킴입니다 (${parsed.protocol}): http 또는 https만 촬영할 수 있습니다`)
  }
  if (!allowRemote && !LOCAL_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(
      `기본 모드에서는 로컬 서버(127.0.0.1/localhost)만 촬영할 수 있습니다: ${url} (외부·배포 화면 촬영은 개인정보 노출 위험을 확인한 뒤 --allow-remote를 명시하세요)`,
    )
  }
}

/** JSON 시나리오 단계를 순서대로 실행하고 스크린샷을 저장한다. */
async function runScenario(
  page: Page,
  steps: ScenarioStep[],
  baseUrl: string,
  outDir: string,
  prefix: string,
  defaultFullPage: boolean,
  allowRemote: boolean,
  capturedFiles: string[],
): Promise<void> {
  let shotIndex = 1
  for (const step of steps) {
    if (step.action === 'goto' && step.target) {
      const targetUrl = step.target.startsWith('http') ? step.target : `${baseUrl}${step.target}`
      assertSafeCaptureTarget(targetUrl, allowRemote)
      await page.goto(targetUrl, { waitUntil: 'load' })
    } else if (step.action === 'wait') {
      await page.waitForTimeout(step.ms ?? 600)
    } else if (step.action === 'click' && step.target) {
      await page.locator(step.target).first().click()
    } else if (step.action === 'fill' && step.target) {
      await page.locator(step.target).first().fill(step.value ?? '')
    } else if (step.action === 'shot') {
      const shotName = step.name ? sanitizeRouteSlug(step.name) : `step-${shotIndex}`
      const fileName = `${prefix}-${shotName}.png`
      await page.screenshot({ path: join(outDir, fileName), fullPage: step.fullPage ?? defaultFullPage })
      capturedFiles.push(fileName)
      shotIndex += 1
    }
  }
}

/** 지정된 뷰포트(1440px/390px)에서 단언 없이 화면 스크린샷·영상을 촬영한다. */
async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2))
  assertSafeCaptureTarget(opts.baseUrl, opts.allowRemote)

  const absOut = resolve(process.cwd(), opts.outDir)
  mkdirSync(absOut, { recursive: true })

  let scenarioSteps: ScenarioStep[] | null = null
  if (opts.scenarioPath) {
    const absScenario = resolve(process.cwd(), opts.scenarioPath)
    if (!existsSync(absScenario)) {
      throw new Error(`시나리오 파일을 찾을 수 없습니다: ${opts.scenarioPath}`)
    }
    scenarioSteps = JSON.parse(readFileSync(absScenario, 'utf8')) as ScenarioStep[]
  }

  const browser = await launchBrowser(opts.channel)
  const capturedFiles: string[] = []
  const consoleErrors: string[] = []

  try {
    for (const vp of opts.viewports) {
      const contextOpts: BrowserContextOptions = {
        viewport: { width: vp.width, height: vp.height },
        deviceScaleFactor: 1,
        ...(opts.recordVideo
          ? { recordVideo: { dir: absOut, size: { width: vp.width, height: vp.height } } }
          : {}),
      }
      const context = await browser.newContext(contextOpts)
      const page = await context.newPage()
      page.on('pageerror', (err) => {
        consoleErrors.push(`[${vp.key}] pageerror: ${err.message}`)
      })

      const prefix = `${vp.key}-${opts.label}`
      const video = opts.recordVideo ? page.video() : null
      let succeeded = false
      try {
        if (scenarioSteps) {
          await runScenario(
            page,
            scenarioSteps,
            opts.baseUrl,
            absOut,
            prefix,
            opts.fullPage,
            opts.allowRemote,
            capturedFiles,
          )
        } else {
          for (const route of opts.routes) {
            const normalizedRoute = route.startsWith('/') ? route : `/${route}`
            const targetUrl = `${opts.baseUrl}${normalizedRoute}`
            assertSafeCaptureTarget(targetUrl, opts.allowRemote)
            await page.goto(targetUrl, { waitUntil: 'load' })
            if (opts.waitMs > 0) {
              await page.waitForTimeout(opts.waitMs)
            }
            const fileName = `${prefix}-${sanitizeRouteSlug(normalizedRoute)}.png`
            await page.screenshot({ path: join(absOut, fileName), fullPage: opts.fullPage })
            capturedFiles.push(fileName)
          }
        }
        succeeded = true
      } finally {
        await context.close()
        if (video) {
          try {
            const rawVideoPath = await video.path()
            if (succeeded) {
              const finalVideoName = `${prefix}.webm`
              renameSync(rawVideoPath, join(absOut, finalVideoName))
              capturedFiles.push(finalVideoName)
            } else {
              rmSync(rawVideoPath, { force: true })
            }
          } catch {
            // 실패 후 임시 비디오 정리가 불가능한 경우 무시한다.
          }
        }
      }
    }
  } finally {
    await browser.close()
  }

  const summaryPath = join(absOut, 'capture-summary.json')
  writeFileSync(
    summaryPath,
    JSON.stringify(
      {
        capturedAt: new Date().toISOString(),
        baseUrl: opts.baseUrl,
        label: opts.label,
        files: capturedFiles,
        pageErrors: consoleErrors,
      },
      null,
      2,
    ),
    'utf8',
  )

  console.log(`[pr:capture] 촬영 완료 (${capturedFiles.length}개 파일) -> ${opts.outDir}`)
  for (const f of capturedFiles) {
    console.log(`  - ${f}`)
  }
  if (consoleErrors.length > 0) {
    console.error(`[pr:capture] 주의: 페이지 오류 ${consoleErrors.length}건 감지`)
    for (const err of consoleErrors) console.error(`  ! ${err}`)
  }
}

await main()
