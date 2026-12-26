import http from 'node:http'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { assertLoopbackHttpUrl, parseArgs, percentile, round } from './lib.mjs'

const args = parseArgs(process.argv.slice(2))
const baseUrl = assertLoopbackHttpUrl(args['base-url'] ?? process.env.PROFILE_BASE_URL ?? 'http://127.0.0.1:5100', 'PROFILE_BASE_URL')
const manifestPath = path.resolve(args.manifest ?? path.join(process.cwd(), '.local/prod-profile/manifest.json'))
const outputPath = path.resolve(args.output ?? path.join(process.cwd(), '.local/prod-profile/media.json'))
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
const agent = new http.Agent({ keepAlive: true, maxSockets: 32 })

function get(pathname, headers = {}) {
  return new Promise((resolve) => {
    const started = process.hrtime.bigint()
    const req = http.request({
      hostname: baseUrl.hostname, port: baseUrl.port, method: 'GET', path: pathname,
      headers: { connection: 'keep-alive', ...headers }, agent,
    }, (res) => {
      let bytes = 0
      res.on('data', (chunk) => { bytes += chunk.length })
      res.on('end', () => resolve({
        ms: Number(process.hrtime.bigint() - started) / 1e6, status: res.statusCode,
        bytes: bytes || Number(res.headers['content-length'] ?? 0), contentLength: Number(res.headers['content-length'] ?? 0),
        range: res.headers['content-range'] ?? null,
      }))
    })
    req.on('error', (error) => resolve({ ms: Number(process.hrtime.bigint() - started) / 1e6, status: 0, bytes: 0, error: error.code || error.message }))
    req.setTimeout(10_000, () => req.destroy(new Error('TIMEOUT')))
    req.end()
  })
}

const summarize = (items) => ({
  count: items.length,
  errors: items.filter((item) => item.error || item.status >= 400 || item.status === 0).length,
  statuses: Object.fromEntries([...new Set(items.map((item) => item.status))].map((status) => [status, items.filter((item) => item.status === status).length])),
  p50: round(percentile(items.map((item) => item.ms), 0.5)),
  p95: round(percentile(items.map((item) => item.ms), 0.95)),
  max: round(Math.max(...items.map((item) => item.ms))),
  bytes: items.reduce((sum, item) => sum + item.bytes, 0),
})

async function main() {
  const pictures = manifest.assets.pictureKeys
  const sizes = [48, 96, 144]
  const thumbnailRequests = []
  const rounds = []
  for (let roundIndex = 0; roundIndex < 4; roundIndex += 1) {
    const started = Date.now()
    const roundItems = []
    for (const name of pictures) {
      for (const size of sizes) {
        const result = await get(`/static/picture/${name}?size=${size}`)
        roundItems.push(result)
        thumbnailRequests.push({ round: roundIndex, ...result })
      }
    }
    rounds.push({ round: roundIndex, wallMs: round(Date.now() - started), ...summarize(roundItems) })
  }
  const batchStarted = Date.now()
  const thumbnailBatch = await Promise.all(Array.from({ length: 12 }, (_, index) =>
    get(`/static/picture/${pictures[index % pictures.length]}?size=${sizes[index % sizes.length]}`)))
  const thumbnailBatchWallMs = round(Date.now() - batchStarted)

  const audioKey = manifest.assets.audioKeys.at(-1)
  const offsets = [0, 131072, 262144, 393216, 524288, 655360, 786432, 917504]
  const rangeResults = []
  for (let index = 0; index < 48; index += 1) {
    const offset = offsets[index % offsets.length]
    rangeResults.push(await get(`/static/audio/${audioKey}`, { Range: `bytes=${offset}-${offset + 65535}` }))
  }
  const fullDownloads = []
  for (let index = 0; index < 3; index += 1) fullDownloads.push(await get(`/static/audio/${audioKey}`))

  const report = {
    version: 1, generatedAt: new Date().toISOString(), transport: 'loopback-http',
    thumbnail: {
      requests: summarize(thumbnailRequests), byRound: rounds,
      concurrentBatch: { count: thumbnailBatch.length, wallMs: thumbnailBatchWallMs, ...summarize(thumbnailBatch) },
    },
    audioRange: { bytesPerRange: 65536, ...summarize(rangeResults) },
    audioFull: { fileBytes: fullDownloads[0]?.bytes ?? null, ...summarize(fullDownloads) },
  }
  await mkdir(path.dirname(outputPath), { recursive: true })
  await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`)
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  agent.destroy()
}

await main()
