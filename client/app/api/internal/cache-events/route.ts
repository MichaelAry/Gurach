import { invalidateTrackCaches } from '@/lib/server/track-cache'
import { loadClientSecretRing, matchesClientSecret } from '@/lib/server/secrets'
import { REQUEST_ID_HEADER, resolveRequestId, writeWebLog } from '@/lib/server/observability'

const SECRET_HEADER = 'x-gurach-cache-secret'
const MAX_BODY_BYTES = 4 * 1024
const OBJECT_ID = /^[a-f\d]{24}$/i
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

type CacheEventType = 'track.activated' | 'track.deleted' | 'track.updated'

interface CacheEventMessage {
  eventId: string
  type: CacheEventType
  trackId: string
}

function response(requestId: string, status: number, body?: Record<string, boolean>) {
  return new Response(body ? JSON.stringify(body) : null, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      [REQUEST_ID_HEADER]: requestId,
      ...(body ? { 'Content-Type': 'application/json; charset=utf-8' } : {}),
    },
  })
}

type BoundedJsonResult =
  | { kind: 'ok'; value: unknown }
  | { kind: 'too-large' }
  | { kind: 'invalid' }

async function readBoundedJson(request: Request): Promise<BoundedJsonResult> {
  const reader = request.body?.getReader()
  if (!reader) return { kind: 'invalid' }
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_BODY_BYTES) {
      await reader.cancel()
      return { kind: 'too-large' }
    }
    chunks.push(value)
  }
  const body = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }
  try {
    return { kind: 'ok', value: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)) as unknown }
  } catch {
    return { kind: 'invalid' }
  }
}

function parseEvent(value: unknown): CacheEventMessage | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const keys = Object.keys(record).sort()
  if (keys.join(',') !== 'eventId,trackId,type') return null
  if (
    typeof record.eventId !== 'string' ||
    typeof record.trackId !== 'string' ||
    !OBJECT_ID.test(record.trackId) ||
    (record.type !== 'track.activated' && record.type !== 'track.deleted' && record.type !== 'track.updated')
  ) return null

  const suffix = record.type === 'track.activated' ? ':activated' : ':updated'
  const eventIdValid = record.type === 'track.deleted'
    ? record.eventId === `track.deleted:${record.trackId.toLowerCase()}`
    : record.eventId.endsWith(suffix) && UUID_V4.test(record.eventId.slice(0, -suffix.length))
  if (!eventIdValid) return null
  return {
    eventId: record.eventId,
    type: record.type,
    trackId: record.trackId.toLowerCase(),
  }
}

async function handlePost(request: Request, requestId: string): Promise<Response> {
  let secrets: string[]
  try {
    secrets = loadClientSecretRing('CACHE_EVENT_SECRET')
  } catch {
    return response(requestId, 503, { error: true })
  }
  if (!secrets.length) return response(requestId, 503, { error: true })
  const supplied = request.headers.get(SECRET_HEADER)
  if (supplied && Buffer.byteLength(supplied, 'utf8') > 512) return response(requestId, 401, { error: true })
  if (!matchesClientSecret(secrets, supplied)) return response(requestId, 401, { error: true })

  const contentType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
  if (contentType !== 'application/json') return response(requestId, 415, { error: true })
  const contentLength = request.headers.get('content-length')
  if (contentLength && (!/^\d+$/.test(contentLength) || Number(contentLength) > MAX_BODY_BYTES)) {
    return response(requestId, 413, { error: true })
  }

  const parsed = await readBoundedJson(request)
  if (parsed.kind === 'too-large') return response(requestId, 413, { error: true })
  if (parsed.kind === 'invalid') return response(requestId, 400, { error: true })
  const event = parseEvent(parsed.value)
  if (!event) return response(requestId, 400, { error: true })

  invalidateTrackCaches(event.trackId, { comments: event.type === 'track.deleted' })
  return response(requestId, 202, { accepted: true })
}

export async function POST(request: Request): Promise<Response> {
  const requestId = resolveRequestId(request.headers.get(REQUEST_ID_HEADER))
  const started = Date.now()
  const result = await handlePost(request, requestId)
  writeWebLog(
    result.status >= 500 ? 'error' : result.status >= 400 ? 'warn' : 'info',
    'web.cache_event',
    { requestId, status: result.status, durationMs: Date.now() - started },
  )
  return result
}
