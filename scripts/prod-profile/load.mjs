import http from 'node:http'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { assertLoopbackHttpUrl, parseArgs, percentile, round } from './lib.mjs'

const execFileAsync = promisify(execFile)
const args = parseArgs(process.argv.slice(2))
const baseUrl = assertLoopbackHttpUrl(args['base-url'] ?? process.env.PROFILE_BASE_URL ?? 'http://127.0.0.1:5100', 'PROFILE_BASE_URL')
const manifestPath = path.resolve(args.manifest ?? path.join(process.cwd(), '.local/prod-profile/manifest.json'))
const outputPath = path.resolve(args.output ?? path.join(process.cwd(), '.local/prod-profile/load.json'))
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
const runId = String(args['run-id'] ?? `profile-${Date.now()}`)
const serverPid = args['server-pid'] ? Number(args['server-pid']) : null
const mongoContainer = args['mongo-container'] ?? process.env.PROFILE_MONGO_CONTAINER ?? null
const MAX_INFLIGHT = Number(args['max-inflight'] ?? 100)
const REQUEST_TIMEOUT_MS = Number(args['timeout-ms'] ?? 5000)
const agent = new http.Agent({ keepAlive: true, maxSockets: 256 })
const tickHz = Number(process.env.CLK_TCK ?? 100)

function rawRequest(method, pathname, { headers = {}, body, parseJson = false } = {}) {
  return new Promise((resolve) => {
    const started = process.hrtime.bigint()
    const request = http.request({
      protocol: baseUrl.protocol, hostname: baseUrl.hostname, port: baseUrl.port,
      method, path: pathname, headers: { connection: 'keep-alive', ...headers }, agent,
    }, (response) => {
      const chunks = []
      let bytes = 0
      response.on('data', (chunk) => { bytes += chunk.length; chunks.push(chunk) })
      response.on('end', () => {
        const ms = Number(process.hrtime.bigint() - started) / 1e6
        let json
        if (parseJson) {
          try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { /* invalid payload is recorded separately */ }
        }
        resolve({ ms, status: response.statusCode ?? 0, bytes, json, error: null })
      })
    })
    request.on('error', (error) => {
      const ms = Number(process.hrtime.bigint() - started) / 1e6
      resolve({ ms, status: 0, bytes: 0, error: error.code || error.message })
    })
    request.setTimeout(REQUEST_TIMEOUT_MS, () => request.destroy(new Error('TIMEOUT')))
    if (body !== undefined) request.end(body)
    else request.end()
  })
}

async function login() {
  const response = await rawRequest('POST', '/auth/login', {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: manifest.loadUser.username, password: manifest.loadUser.password }),
    parseJson: true,
  })
  if (response.status !== 200 || !response.json?.token) throw new Error(`Login failed: HTTP ${response.status} ${response.error ?? ''}`)
  return response
}

function awaitAll(tasks) {
  return Promise.allSettled(tasks)
}

async function readServer(pid) {
  if (!pid) return null
  try {
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8')
    const close = stat.lastIndexOf(')')
    const fields = stat.slice(close + 2).trim().split(/\s+/)
    const status = await readFile(`/proc/${pid}/status`, 'utf8')
    const rss = /VmRSS:\s+(\d+)\s+kB/.exec(status)?.[1]
    return { ticks: Number(fields[11]) + Number(fields[12]), rssKiB: rss ? Number(rss) : null }
  } catch {
    return null
  }
}

async function dockerStats() {
  if (!mongoContainer) return null
  try {
    const { stdout } = await execFileAsync('docker', ['stats', '--no-stream', '--format', '{{json .}}', mongoContainer], { timeout: 5000 })
    const data = JSON.parse(stdout.trim())
    return { cpuPercent: data.CPUPerc, memoryUsage: data.MemUsage, memoryPercent: data.MemPerc }
  } catch {
    return null
  }
}

function sample(sys, kind, response, startedAt) {
  const ok = !response.error && response.status >= 200 && response.status < 400
  return {
    kind, atMs: Date.now() - startedAt, ms: response.ms, status: response.status,
    bytes: response.bytes, error: response.error, ok,
    is5xx: response.status >= 500, is429: response.status === 429, is4xx: response.status >= 400 && response.status < 500 && response.status !== 429,
  }
}

function summarizeList(values) {
  if (!values.length) return { count: 0, p50: null, p95: null, p99: null, max: null, mean: null }
  return {
    count: values.length,
    p50: round(percentile(values, 0.5)), p95: round(percentile(values, 0.95)), p99: round(percentile(values, 0.99)),
    max: round(Math.max(...values)), mean: round(values.reduce((a, b) => a + b, 0) / values.length),
  }
}

function summarizeSamples(samples, startedAt, durationMs, extra = {}) {
  const total = samples.length
  const ok = samples.filter((item) => item.ok).length
  const network = samples.filter((item) => item.error).length
  const s5xx = samples.filter((item) => item.is5xx).length
  const s429 = samples.filter((item) => item.is429).length
  const s4xx = samples.filter((item) => item.is4xx).length
  const groups = {}
  const kinds = {}
  for (const item of samples) {
    const group = item.kind.split('_')[0]
    ;(groups[group] ??= []).push(item)
    ;(kinds[item.kind] ??= []).push(item)
  }
  const summarizeBucket = (items) => ({
    ...summarizeList(items.map((item) => item.ms)),
    errors: items.filter((item) => !item.ok).length,
    networkErrors: items.filter((item) => item.error).length,
    status5xx: items.filter((item) => item.is5xx).length,
    status429: items.filter((item) => item.is429).length,
    status4xx: items.filter((item) => item.is4xx).length,
  })
  const byGroup = Object.fromEntries(Object.entries(groups).map(([name, items]) => [name, {
    ...summarizeBucket(items),
    bytes: items.reduce((sum, item) => sum + item.bytes, 0),
    rps: round(items.length / (durationMs / 1000)),
  }]))
  const byKind = Object.fromEntries(Object.entries(kinds).map(([name, items]) => [name, {
    ...summarizeBucket(items), bytes: items.reduce((sum, item) => sum + item.bytes, 0),
  }]))
  const buckets = []
  const bucketCount = Math.ceil(durationMs / 1000)
  for (let second = 0; second < bucketCount; second += 1) {
    const inBucket = samples.filter((item) => item.atMs >= second * 1000 && item.atMs < (second + 1) * 1000)
    if (inBucket.length) buckets.push({ second, count: inBucket.length, ...summarizeBucket(inBucket) })
  }
  return {
    ...extra,
    durationMs, samples: total, achievedRps: round(total / (durationMs / 1000)),
    ok, errors: total - ok, networkErrors: network, status5xx: s5xx, status429: s429, status4xx: s4xx,
    bytes: samples.reduce((sum, item) => sum + item.bytes, 0),
    latencyMs: summarizeList(samples.map((item) => item.ms)),
    byGroup, byKind, buckets,
  }
}

function makeTasks(ctx) {
  const audioKey = manifest.assets.audioKeys[Math.max(0, manifest.assets.audioKeys.length - 1)]
  const trackIds = [...manifest.samples.popularTrackIds, ...manifest.samples.ownedTrackIds, ...manifest.samples.firstTrackIds]
  const searchTerms = manifest.samples.searchTerms
  let counter = 0
  const pick = (list) => list[(counter++) % list.length]
  const authed = { authorization: `Bearer ${ctx.token}` }
  const apiTasks = {
    list: () => rawRequest('GET', '/tracks?count=20'),
    search: () => {
      const key = ['common', 'medium', 'rare', 'absent'][counter++ % 4]
      return rawRequest('GET', `/tracks/search?query=${encodeURIComponent(searchTerms[key])}&count=20`)
    },
    detail: () => rawRequest('GET', `/tracks/${pick(trackIds)}`),
    resolve: () => rawRequest('POST', '/tracks/resolve', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ids: trackIds.slice(counter++ % 20, (counter++ % 20) + 5) }),
    }),
    random: () => rawRequest('GET', '/tracks/random'),
    comments: () => rawRequest('GET', `/tracks/${pick(trackIds)}/comments?count=20`),
    homeReleases: () => rawRequest('GET', '/home/releases'),
    homePopular: () => rawRequest('GET', '/home/popular'),
    unread: () => rawRequest('GET', '/notifications/unread-count', { headers: authed }),
    notifications: () => rawRequest('GET', '/notifications?count=20', { headers: authed }),
    activity: () => rawRequest('GET', '/home/activity', { headers: authed }),
    discovery: () => rawRequest('GET', '/home/discovery', { headers: authed }),
    queueGet: () => rawRequest('GET', '/queue', { headers: authed }),
  }
  // 100-slot deterministic mix for API reads (PROD-03 profile proposal).
  const wheel = [
    ...Array(26).fill('list'), ...Array(22).fill('search'), ...Array(16).fill('detail'),
    ...Array(4).fill('random'), ...Array(8).fill('comments'),
    ...Array(2).fill('homeReleases'), ...Array(2).fill('homePopular'),
    ...Array(4).fill('unread'), ...Array(4).fill('notifications'), ...Array(4).fill('activity'),
    ...Array(4).fill('discovery'), ...Array(4).fill('queueGet'),
  ]
  const rangeOffsets = [0, 131072, 262144, 524288, 1048576, 1572864]
  const rangeTasks = () => {
    const offset = rangeOffsets[counter++ % rangeOffsets.length]
    return rawRequest('GET', `/static/audio/${audioKey}`, { headers: { Range: `bytes=${offset}-${offset + 131071}` } })
  }
  const queueState = { revision: ctx.queueRevision, entries: ctx.queueEntries, chain: Promise.resolve() }
  const queuePut = () => new Promise((resolve) => {
    queueState.chain = queueState.chain.then(async () => {
      const response = await rawRequest('PUT', '/queue', {
        headers: { ...authed, 'content-type': 'application/json' },
        body: JSON.stringify({
          expectedRevision: queueState.revision,
          mutationId: randomUUID(),
          entries: queueState.entries.map((entry) => ({ entryId: entry.entryId, trackId: entry.trackId, source: entry.source ?? 'automatic' })),
        }),
        parseJson: true,
      })
      if (response.status === 200 && Number.isSafeInteger(response.json?.revision)) {
        queueState.revision = response.json.revision
        ctx.finalQueueRevision = response.json.revision
      }
      resolve(response)
    }).catch((error) => resolve({ ms: 0, status: 0, bytes: 0, error: error.code || error.message }))
  })
  const listenPut = () => rawRequest('POST', '/account/listens', {
    headers: { ...authed, 'content-type': 'application/json' },
    body: JSON.stringify({ trackId: pick(trackIds), playbackId: randomUUID() }),
  })
  return { apiTasks, wheel, rangeTasks, queuePut, listenPut }
}

async function runStage(name, config, ctx, tasks) {
  const durationMs = Math.round(config.durationSec * 1000)
  const samples = []
  let active = 0
  let dropped = 0
  const inflight = new Set()
  const startedAt = Date.now()
  const serverBefore = await readServer(serverPid)
  const dockerBefore = config.sampleDocker ? await dockerStats() : null
  let dockerMid = null
  const midTimer = config.sampleDocker ? setTimeout(() => { dockerStats().then((value) => { dockerMid = value }) }, Math.max(500, Math.floor(durationMs / 2))) : null
  const launch = (kind, execute) => {
    if (active >= MAX_INFLIGHT) { dropped += 1; return }
    active += 1
    const promise = (async () => {
      const response = await execute()
      const result = sample(null, kind, response, startedAt)
      samples.push(result)
    })().finally(() => { active -= 1; inflight.delete(promise) })
    inflight.add(promise)
  }
  const schedule = (rate, make) => {
    if (!rate) return Promise.resolve()
    const expectedTotal = Math.max(1, Math.round(rate * config.durationSec))
    let launched = 0
    return new Promise((resolve) => {
      const timer = setInterval(() => {
        const elapsed = Date.now() - startedAt
        const due = Math.min(expectedTotal, Math.floor(elapsed * rate / 1000))
        while (launched < due) {
          const index = launched
          launched += 1
          const kind = make(index)
          if (kind) launch(kind.kind, kind.execute)
        }
        if (elapsed >= durationMs) { clearInterval(timer); resolve() }
      }, 10)
    })
  }

  const schedulers = []
  if (config.apiRps) {
    schedulers.push(schedule(config.apiRps, (index) => {
      const key = tasks.wheel[index % tasks.wheel.length]
      return { kind: `api_${key}`, execute: tasks.apiTasks[key] }
    }))
  }
  if (config.streamRps) schedulers.push(schedule(config.streamRps, () => ({ kind: 'stream_range', execute: tasks.rangeTasks })))
  if (config.queueWriteRps) schedulers.push(schedule(config.queueWriteRps, () => ({ kind: 'write_queue', execute: tasks.queuePut })))
  if (config.listenRps) schedulers.push(schedule(config.listenRps, () => ({ kind: 'write_listen', execute: tasks.listenPut })))
  await Promise.all(schedulers)
  // Wait for requests already launched, bounded by the request timeout.
  while (inflight.size) await Promise.race(inflight)
  if (midTimer) clearTimeout(midTimer)
  const duration = Math.max(1, Date.now() - startedAt)
  const serverAfter = await readServer(serverPid)
  const dockerAfter = config.sampleDocker ? await dockerStats() : null
  const utilization = {}
  if (serverBefore && serverAfter) {
    utilization.serverCpuPercent = round(((serverAfter.ticks - serverBefore.ticks) / tickHz) / (duration / 1000) * 100, 1)
    utilization.serverRssMiB = round(serverAfter.rssKiB / 1024, 1)
  }
  if (dockerBefore || dockerMid || dockerAfter) utilization.mongo = { before: dockerBefore, mid: dockerMid, after: dockerAfter }
  return summarizeSamples(samples, startedAt, duration, {
    name,
    planned: { durationSec: config.durationSec, apiRps: config.apiRps ?? 0, streamRps: config.streamRps ?? 0,
      simulatedStreams: config.streams ?? 0, queueWriteRps: config.queueWriteRps ?? 0, listenRps: config.listenRps ?? 0 },
    generatorDropped: dropped,
    utilization,
  })
}

async function runCold(ctx, tasks) {
  const cases = [
    ['api_list', tasks.apiTasks.list], ['api_search_common', tasks.apiTasks.search],
    ['api_detail', tasks.apiTasks.detail], ['api_random', tasks.apiTasks.random],
    ['api_resolve', tasks.apiTasks.resolve], ['api_comments', tasks.apiTasks.comments],
    ['api_homeReleases', tasks.apiTasks.homeReleases], ['api_homePopular', tasks.apiTasks.homePopular],
    ['api_unread', tasks.apiTasks.unread], ['api_notifications', tasks.apiTasks.notifications],
    ['api_activity', tasks.apiTasks.activity], ['api_discovery', tasks.apiTasks.discovery],
    ['api_queueGet', tasks.apiTasks.queueGet], ['stream_range', tasks.rangeTasks],
  ]
  const samples = []
  const first = {}
  const startedAt = Date.now()
  const serverBefore = await readServer(serverPid)
  for (let roundIndex = 0; roundIndex < 3; roundIndex += 1) {
    for (const [kind, execute] of cases) {
      const response = await execute()
      const result = sample(null, kind, response, startedAt)
      samples.push(result)
      if (roundIndex === 0) first[kind] = { ms: round(response.ms), status: response.status, bytes: response.bytes }
    }
  }
  const serverAfter = await readServer(serverPid)
  const duration = Math.max(1, Date.now() - startedAt)
  const warmSamples = samples.filter((_, index) => Math.floor(index / cases.length) > 0)
  return summarizeSamples(samples, startedAt, duration, {
    name: 'cold',
    note: 'sequential 3 passes: first request per endpoint kept in coldFirstMs; rounds 2-3 reflect warm Mongo plan cache',
    coldFirstMs: first,
    serverCpuPercent: serverBefore && serverAfter ? round(((serverAfter.ticks - serverBefore.ticks) / tickHz) / (duration / 1000) * 100, 1) : null,
    warmLatencyMs: summarizeList(warmSamples.map((item) => item.ms)),
  })
}

async function waitUpload(ctx, operationId, startedAt) {
  const deadline = Date.now() + 35_000
  const observed = []
  let processingAt = null
  let final = null
  while (Date.now() < deadline) {
    const response = await rawRequest('GET', `/tracks/uploads/${operationId}`, { headers: { authorization: `Bearer ${ctx.token}` }, parseJson: true })
    if (response.status !== 200 || !response.json) {
      final = { status: 'http_error', httpStatus: response.status, atMs: Date.now() - startedAt }
      break
    }
    const status = response.json.status
    if (!observed.includes(status)) {
      observed.push(status)
      if (status === 'processing' && processingAt === null) processingAt = Date.now() - startedAt
    }
    if (status === 'published' || status === 'failed') {
      final = { status, atMs: Date.now() - startedAt, errorCode: response.json.errorCode ?? null, trackId: response.json.trackId ?? null }
      break
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  return { observed, processingAtMs: processingAt, final: final ?? { status: 'timeout', atMs: Date.now() - startedAt } }
}

async function runUploads(ctx) {
  const staticDir = manifest.staticDir
  const uploaded = []
  const startedAt = Date.now()
  async function form(name, audioKey, pictureKey) {
    const audio = await readFile(path.join(staticDir, 'audio', audioKey))
    const picture = await readFile(path.join(staticDir, 'picture', pictureKey))
    const data = new FormData()
    data.append('name', name)
    data.append('artist', 'Profile Artist')
    data.append('text', 'synthetic profile upload')
    data.append('duration', '5')
    data.append('picture', new Blob([picture], { type: 'image/jpeg' }), 'cover.jpg')
    data.append('audio', new Blob([audio], { type: 'audio/mpeg' }), 'audio.mp3')
    return data
  }
  async function upload(name, route, audioKey, pictureKey) {
    const started = Date.now()
    const data = await form(name, audioKey, pictureKey)
    const response = await fetch(`${baseUrl.origin}${route}`, {
      method: 'POST', headers: { authorization: `Bearer ${ctx.token}` }, body: data,
    })
    const body = await response.json().catch(() => null)
    return { name, beganAtMs: started - startedAt, responseMs: Date.now() - started, status: response.status, body }
  }
  const key = (index) => manifest.assets.audioKeys[index]
  const picture = manifest.assets.pictureKeys[0]
  // Two concurrent background jobs exercise the bounded media worker and lease.
  const bgStarted = Date.now()
  const [bg1, bg2] = await Promise.all([
    upload(`${runId}-bg-a`, '/tracks/uploads', key(0), picture),
    upload(`${runId}-bg-b`, '/tracks/uploads', key(1), picture),
  ])
  const background = []
  for (const result of [bg1, bg2]) {
    if (result.status !== 202 || !result.body?.operationId) {
      background.push({ status: result.status, responseMs: round(result.responseMs), poll: null, error: result.body?.error?.code ?? null })
      continue
    }
    background.push({ status: result.status, responseMs: round(result.responseMs), poll: await waitUpload(ctx, result.body.operationId, bgStarted) })
  }
  const sync = await upload(`${runId}-sync`, '/tracks', key(2), picture)
  uploaded.push(...background, sync)
  const uploads = {
    name: 'uploads',
    durationMs: Date.now() - startedAt,
    background: background.map((item) => ({
      status: item.status, responseMs: round(item.responseMs),
      poll: item.poll ? { observed: item.poll.observed, processingAtMs: item.poll.processingAtMs, final: item.poll.final } : null,
    })),
    sync: { status: sync.status, responseMs: round(sync.responseMs), error: sync.body?.error?.code ?? null },
  }
  return uploads
}

async function main() {
  const host = {
    cpus: os.cpus().length, totalMemMiB: round(os.totalmem() / 1024 / 1024, 1),
    freeMemMiB: round(os.freemem() / 1024 / 1024, 1),
    loadAvgStart: os.loadavg().map((value) => round(value, 2)),
    node: process.version,
  }
  const loginResponse = await login()
  const loginSample = { ms: round(loginResponse.ms), status: loginResponse.status }
  const ctx = { token: loginResponse.json.token }
  const queue = await rawRequest('GET', '/queue', { headers: { authorization: `Bearer ${ctx.token}` }, parseJson: true })
  if (queue.status !== 200 || !queue.json) throw new Error(`Queue read failed: ${queue.status}`)
  ctx.queueRevision = queue.json.revision
  ctx.queueEntries = queue.json.entries
  const tasks = makeTasks(ctx)

  const requested = String(args.stages ?? 'cold,warmup,p1,p2,p3,recovery,p4,saturation,uploads').split(',').filter(Boolean)
  const stages = []
  const byName = (name) => stages.find((stage) => stage.name === name)

  if (requested.includes('cold')) stages.push(await runCold(ctx, tasks))
  if (requested.includes('warmup')) await runStage('warmup', { durationSec: 3, apiRps: 10, streamRps: 2 }, ctx, tasks)
  const configs = {
    p1: { durationSec: 20, apiRps: 20, streams: 25, streamRps: 5, queueWriteRps: 1, listenRps: 5, sampleDocker: true },
    p2: { durationSec: 12, apiRps: 100, streams: 100, streamRps: 20, queueWriteRps: 5, listenRps: 20, sampleDocker: true },
    p3: { durationSec: 8, apiRps: 200, streams: 200, streamRps: 40, queueWriteRps: 10, listenRps: 40, sampleDocker: true },
    recovery: { durationSec: 12, apiRps: 20, streams: 25, streamRps: 5, queueWriteRps: 1, listenRps: 5 },
    p4: { durationSec: 30, apiRps: 20, streams: 25, streamRps: 5, queueWriteRps: 1, listenRps: 5, sampleDocker: true },
  }
  for (const name of ['p1', 'p2', 'p3', 'recovery', 'p4']) {
    if (requested.includes(name)) stages.push(await runStage(name, configs[name], ctx, tasks))
  }
  if (requested.includes('saturation')) {
    for (const rps of [25, 50, 100, 150, 200]) {
      if (rps === 100 && requested.includes('p2')) {
        // still measure isolated read-only levels; P2 includes writes/streams
      }
      const stage = await runStage(`sat_${rps}`, { durationSec: 4, apiRps: rps, streams: 0, streamRps: 0, queueWriteRps: 0, listenRps: 0 }, ctx, tasks)
      stages.push(stage)
      if ((stage.latencyMs.p95 ?? 0) > 1000 || stage.errors / Math.max(1, stage.samples) > 0.02) break
    }
  }
  if (requested.includes('uploads')) stages.push(await runUploads(ctx))

  const hostAfter = { loadAvgEnd: os.loadavg().map((value) => round(value, 2)), freeMemMiB: round(os.freemem() / 1024 / 1024, 1) }
  const result = {
    version: 1, runId, generatedAt: new Date().toISOString(),
    transport: 'loopback-http', manifestCounts: manifest.counts, assets: { ...manifest.assets, keys: undefined },
    host: { ...host, ...hostAfter, kernel: os.release() },
    limits: { maxInflight: MAX_INFLIGHT, requestTimeoutMs: REQUEST_TIMEOUT_MS },
    login: loginSample,
    queue: { initialRevision: ctx.queueRevision, entries: ctx.queueEntries.length, finalRevision: ctx.finalQueueRevision ?? ctx.queueRevision },
    stages,
  }
  await mkdir(path.dirname(outputPath), { recursive: true })
  await writeFile(outputPath, `${JSON.stringify(result, null, 2)}\n`)
  const concise = stages.map((stage) => stage.name === 'uploads'
    ? { name: stage.name, durationMs: stage.durationMs, background: stage.background.map((item) => ({ status: item.status, responseMs: item.responseMs, poll: item.poll })), sync: stage.sync }
    : { name: stage.name, samples: stage.samples, errors: stage.errors, rps: stage.achievedRps, p50: stage.latencyMs.p50, p95: stage.latencyMs.p95, p99: stage.latencyMs.p99, dropped: stage.generatorDropped, cpu: stage.utilization?.serverCpuPercent ?? stage.serverCpuPercent ?? null })
  process.stdout.write(`${JSON.stringify({ outputPath, runId, login: loginSample, stages: concise }, null, 2)}\n`)
  agent.destroy()
}

await main()
