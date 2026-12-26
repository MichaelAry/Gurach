import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { assertLoopbackHttpUrl, parseArgs, requireClient, round } from './lib.mjs'

const { chromium } = requireClient('@playwright/test')
const args = parseArgs(process.argv.slice(2))
const baseUrl = assertLoopbackHttpUrl(args['base-url'] ?? process.env.PROFILE_WEB_URL ?? 'http://127.0.0.1:5200', 'PROFILE_WEB_URL')
const manifestPath = path.resolve(args.manifest ?? path.join(process.cwd(), '.local/prod-profile/manifest.json'))
const outputPath = path.resolve(args.output ?? path.join(process.cwd(), '.local/prod-profile/browser.json'))
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
const allowedHosts = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

const initMetrics = () => {
  const metrics = { lcp: 0, cls: 0, longTasks: [] }
  window.__profileMetrics = metrics
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) metrics.lcp = Math.max(metrics.lcp, entry.startTime)
    }).observe({ type: 'largest-contentful-paint', buffered: true })
  } catch { /* unsupported metric */ }
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) if (!entry.hadRecentInput) metrics.cls += entry.value
    }).observe({ type: 'layout-shift', buffered: true })
  } catch { /* unsupported metric */ }
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) metrics.longTasks.push({ start: entry.startTime, duration: entry.duration })
    }).observe({ type: 'longtask', buffered: true })
  } catch { /* unsupported metric */ }
  performance.setResourceTimingBufferSize(500)
}

function resourceSummary() {
  const nav = performance.getEntriesByType('navigation')[0]
  const resources = performance.getEntriesByType('resource')
  const sum = (items, key) => items.reduce((total, item) => total + (Number(item[key]) || 0), 0)
  const scripts = resources.filter((item) => item.initiatorType === 'script' || /\.js(\?|$)/.test(item.name))
  const images = resources.filter((item) => item.initiatorType === 'img' || /\/static\/picture\//.test(item.name))
  const metrics = window.__profileMetrics ?? { lcp: 0, cls: 0, longTasks: [] }
  return {
    ttfbMs: nav?.responseStart ?? null,
    domContentLoadedMs: nav?.domContentLoadedEventEnd ?? null,
    loadMs: nav?.loadEventEnd ?? null,
    lcpMs: metrics.lcp,
    cls: metrics.cls,
    longTaskCount: metrics.longTasks.length,
    longTaskMs: metrics.longTasks.reduce((total, item) => total + item.duration, 0),
    jsRequests: scripts.length,
    jsTransferBytes: sum(scripts, 'transferSize'),
    jsDecodedBytes: sum(scripts, 'decodedBodySize'),
    imageRequests: images.length,
    imageTransferBytes: sum(images, 'transferSize'),
    totalTransferBytes: sum(resources, 'transferSize') + (nav?.transferSize ?? 0),
    resourceCount: resources.length,
    domNodes: document.querySelectorAll('*').length,
  }
}

async function isolatedContext(browser, { mobile = false } = {}) {
  const context = await browser.newContext({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    locale: 'ru-RU',
    extraHTTPHeaders: { 'Accept-Language': 'ru' },
  })
  await context.addCookies([{ name: 'NEXT_LOCALE', value: 'ru', domain: '127.0.0.1', path: '/' }])
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.protocol === 'data:' || url.protocol === 'blob:' || allowedHosts.has(url.hostname)) return route.continue()
    return route.abort()
  })
  return context
}

async function measurePage(browser, label, pathname, { reload = true, mobile = false, waitAfterMs = 500 } = {}) {
  const context = await isolatedContext(browser, { mobile })
  const page = await context.newPage()
  const pageErrors = []
  const failedRequests = []
  const abortedRequests = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  page.on('requestfailed', (request) => {
    const entry = `${request.method()} ${request.url()} ${request.failure()?.errorText ?? ''}`.trim()
    if ((request.failure()?.errorText ?? '').includes('ERR_ABORTED')) abortedRequests.push(entry)
    else failedRequests.push(entry)
  })
  await page.addInitScript(initMetrics)
  const started = Date.now()
  const response = await page.goto(`${baseUrl.origin}${pathname}`, { waitUntil: 'load', timeout: 15_000 })
  await page.waitForTimeout(waitAfterMs)
  const navigationMs = Date.now() - started
  const cold = await page.evaluate(resourceSummary)
  let warm = null
  if (reload) {
    const startedReload = Date.now()
    await page.reload({ waitUntil: 'load', timeout: 15_000 })
    await page.waitForTimeout(waitAfterMs)
    warm = { ...(await page.evaluate(resourceSummary)), totalMs: Date.now() - startedReload }
  }
  const result = {
    label, pathname, status: response?.status() ?? 0,
    cold: { ...cold, totalMs: navigationMs, status: response?.status() ?? 0 },
    warm, pageErrors, failedRequests, abortedRequests,
  }
  return { context, page, result }
}

async function main() {
  const startedAt = Date.now()
  const browser = await chromium.launch({
    headless: true,
    args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required', '--disable-dev-shm-usage'],
  })
  const results = []
  try {
    const home = await measurePage(browser, 'home-desktop', '/')
    results.push(home.result); await home.context.close()
    const tracks = await measurePage(browser, 'catalogue-desktop', '/tracks')
    // Search interaction on the warmed catalogue page.
    const search = { query: 'Synthetic Track 05' }
    try {
      const input = tracks.page.getByRole('searchbox')
      await input.waitFor({ state: 'visible', timeout: 5000 })
      const responsePromise = tracks.page.waitForResponse((response) => response.url().includes('/api/tracks/search') && response.status() === 200, { timeout: 10_000 })
      const startedSearch = Date.now()
      await input.fill(search.query)
      const response = await responsePromise
      search.fillToResponseMs = Date.now() - startedSearch
      const body = await response.json()
      const first = body.items?.[0]
      search.firstResultId = first?._id ?? null
      if (first?._id) {
        await tracks.page.locator(`main a[href="/tracks/${first._id}"]`).first().waitFor({ state: 'visible', timeout: 5000 })
        search.fillToRenderedMs = Date.now() - startedSearch
      } else {
        search.fillToRenderedMs = search.fillToResponseMs
      }
    } catch (error) {
      search.error = error.message
    }
    tracks.result.search = search
    // First audio: click Play and observe the media element plus Range traffic.
    const audioRequests = []
    tracks.page.on('response', (response) => {
      if (!response.url().includes('/static/audio/')) return
      const request = response.request()
      audioRequests.push({
        status: response.status(), bytes: Number(response.headers()['content-length'] ?? 0),
        range: request.headers().range ?? null, fromServiceWorker: response.fromServiceWorker(),
      })
    })
    const play = { label: 'first-audio' }
    try {
      const button = tracks.page.locator('button[aria-label^="Играть "], button[aria-label^="Play "]').first()
      await button.waitFor({ state: 'visible', timeout: 5000 })
      const startedPlay = Date.now()
      await button.click()
      await tracks.page.waitForFunction(() => {
        const audio = document.querySelector('audio')
        return Boolean(audio && !audio.paused && audio.readyState >= 2 && audio.currentTime >= 0)
      }, { timeout: 8000 })
      play.clickToPlayingMs = Date.now() - startedPlay
      await tracks.page.waitForTimeout(3000)
      play.rangeRequestCount = audioRequests.length
      play.rangeBytes = audioRequests.reduce((sum, item) => sum + item.bytes, 0)
      play.audioRequests = audioRequests.slice(0, 20)
      const waveform = {}
      try {
        const waveformRequests = []
        const listener = (response) => {
          if (!response.url().includes('/static/audio/')) return
          waveformRequests.push({ status: response.status(), bytes: Number(response.headers()['content-length'] ?? 0), range: response.request().headers().range ?? null })
        }
        tracks.page.on('response', listener)
        const startedWaveform = Date.now()
        await tracks.page.getByRole('button', { name: 'Открыть полноэкранный плеер' }).click()
        await tracks.page.waitForURL(/\/player\?returnTo=/)
        await tracks.page.locator('[data-waveform="ready"]').waitFor({ state: 'visible', timeout: 5000 })
        waveform.readyMs = Date.now() - startedWaveform
        waveform.requests = waveformRequests
        waveform.requestCount = waveformRequests.length
        waveform.bytes = waveformRequests.reduce((sum, item) => sum + (item.bytes || 0), 0)
        tracks.page.off('response', listener)
      } catch (error) {
        waveform.error = error.message
      }
      play.waveform = waveform
    } catch (error) {
      play.error = error.message
      play.rangeRequestCount = audioRequests.length
      play.rangeBytes = audioRequests.reduce((sum, item) => sum + item.bytes, 0)
    }
    tracks.result.play = play
    results.push(tracks.result); await tracks.context.close()
    const detail = await measurePage(browser, 'track-detail-desktop', `/tracks/${manifest.samples.popularTrackIds[0]}`, { reload: false })
    results.push(detail.result); await detail.context.close()
    const narrow = await measurePage(browser, 'catalogue-mobile', '/tracks', { reload: false, mobile: true })
    results.push(narrow.result); await narrow.context.close()
  } finally {
    await browser.close()
  }
  const report = {
    version: 1, generatedAt: new Date().toISOString(), transport: 'loopback-only',
    durationMs: Date.now() - startedAt, pages: results,
    summary: {
      coldTtfbMs: results.map((item) => item.cold.ttfbMs),
      coldLcpMs: results.map((item) => item.cold.lcpMs),
      coldJsTransferBytes: results.map((item) => item.cold.jsTransferBytes),
      searchMs: results.find((item) => item.label === 'catalogue-desktop')?.search?.fillToRenderedMs ?? null,
      firstAudioMs: results.find((item) => item.label === 'catalogue-desktop')?.play?.clickToPlayingMs ?? null,
    },
  }
  await mkdir(path.dirname(outputPath), { recursive: true })
  await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`)
  process.stdout.write(`${JSON.stringify({ outputPath, pages: results.map((item) => ({
    label: item.label, status: item.status, cold: { ttfb: round(item.cold.ttfbMs), lcp: round(item.cold.lcpMs), cls: item.cold.cls, jsTransferBytes: item.cold.jsTransferBytes, totalTransferBytes: item.cold.totalTransferBytes, longTasks: item.cold.longTaskCount, longTaskMs: round(item.cold.longTaskMs), domNodes: item.cold.domNodes },
    warm: item.warm ? { ttfb: round(item.warm.ttfbMs), lcp: round(item.warm.lcpMs), cls: item.warm.cls, totalTransferBytes: item.warm.totalTransferBytes } : null,
    search: item.search, play: item.play, pageErrors: item.pageErrors, failedRequests: item.failedRequests, abortedRequests: item.abortedRequests.length,
  })) }, null, 2)}\n`)
  if (!results.length) process.exitCode = 1
}

await main()
