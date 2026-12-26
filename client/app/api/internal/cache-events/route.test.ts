import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

const { revalidatePath, revalidateTag } = vi.hoisted(() => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }))
vi.mock('next/cache', () => ({ revalidatePath, revalidateTag }))

import { POST } from './route'

const secret = 'test_cache_event_secret_is_at_least_32_chars_long'
const trackId = '507f1f77bcf86cd799439011'

function eventRequest(body: unknown, token = secret, headers: Record<string, string> = {}) {
  return new Request('http://localhost/api/internal/cache-events', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-gurach-cache-secret': token,
      ...headers,
    },
    body: JSON.stringify(body),
  })
}

describe('internal cache event route', () => {
  afterEach(() => vi.unstubAllEnvs())
  beforeEach(() => {
    vi.stubEnv('CACHE_EVENT_SECRET', secret)
    revalidateTag.mockClear()
    revalidatePath.mockClear()
  })

  it('derives activation tags from the fixed event payload and immediately expires them', async () => {
    const response = await POST(eventRequest({
      eventId: 'c663e4bb-4331-4d52-a191-130342a149d5:activated',
      type: 'track.activated',
      trackId,
    }))

    expect(response.status).toBe(202)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('x-request-id')).toMatch(/^[\da-f-]{36}$/)
    expect(revalidateTag.mock.calls).toEqual([
      ['tracks', { expire: 0 }],
      [`track:${trackId}`, { expire: 0 }],
    ])
    expect(revalidatePath).toHaveBeenCalledWith(`/tracks/${trackId}`)
  })

  it('also expires comments for deleted tracks', async () => {
    const response = await POST(eventRequest({
      eventId: `track.deleted:${trackId}`,
      type: 'track.deleted',
      trackId,
    }))

    expect(response.status).toBe(202)
    expect(revalidateTag.mock.calls).toEqual([
      ['tracks', { expire: 0 }],
      [`track:${trackId}`, { expire: 0 }],
      [`track-comments:${trackId}`, { expire: 0 }],
    ])
  })

  it('preserves the worker request ID and logs only safe correlation metadata', async () => {
    const stdout: string[] = []
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => { stdout.push(String(chunk)); return true }) as typeof process.stdout.write)
    const response = await POST(eventRequest({
      eventId: 'c663e4bb-4331-4d52-a191-130342a149d5:activated',
      type: 'track.activated',
      trackId,
    }, secret, { 'x-request-id': 'worker-request-123' }))
    expect(response.status).toBe(202)
    expect(response.headers.get('x-request-id')).toBe('worker-request-123')
    const logged = stdout.join('')
    expect(logged).not.toContain(trackId)
    expect(logged).not.toContain(secret)
    expect(JSON.parse(logged.trim())).toMatchObject({
      service: 'web',
      event: 'web.cache_event',
      requestId: 'worker-request-123',
      status: 202,
    })
  })

  it('rejects event IDs that do not correspond to the event kind', async () => {
    const response = await POST(eventRequest({
      eventId: 'client-chosen-tag',
      type: 'track.deleted',
      trackId,
    }))
    expect(response.status).toBe(400)
    expect(revalidateTag).not.toHaveBeenCalled()
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it('rejects bad secrets, malformed shapes, oversized bodies and missing production configuration', async () => {
    expect((await POST(eventRequest({}, 'wrong-secret'))).status).toBe(401)
    expect((await POST(eventRequest({ type: 'track.deleted', trackId, eventId: `track.deleted:${trackId}`, tag: 'arbitrary' }))).status).toBe(400)
    expect((await POST(eventRequest({}, secret, { 'content-length': '5000' }))).status).toBe(413)
    expect((await POST(eventRequest('x'.repeat(5000), secret, { 'content-length': '' }))).status).toBe(413)
    vi.stubEnv('CACHE_EVENT_SECRET', '')
    expect((await POST(eventRequest({}))).status).toBe(503)
  })

  it('accepts the previous secret only during the bounded rotation window', async () => {
    const oldSecret = 'o'.repeat(40)
    const body = { eventId: 'c663e4bb-4331-4d52-a191-130342a149d5:activated', type: 'track.activated', trackId }
    vi.stubEnv('CACHE_EVENT_SECRET_PREVIOUS', oldSecret)
    expect((await POST(eventRequest(body, oldSecret))).status).toBe(202)
    vi.stubEnv('CACHE_EVENT_SECRET_PREVIOUS', '')
    expect((await POST(eventRequest(body, oldSecret))).status).toBe(401)
  })
})
