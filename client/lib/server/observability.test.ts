import { afterEach, describe, expect, it, vi } from 'vitest'
import { normalizeWebRoute, resolveRequestId, writeWebLog } from './observability'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('web observability helpers', () => {
  it('accepts safe request IDs and generates fresh ones otherwise', () => {
    expect(resolveRequestId('web.request:123')).toBe('web.request:123')
    const first = resolveRequestId('bad id')
    const second = resolveRequestId(undefined)
    expect(first).toMatch(/^[\da-f-]{36}$/)
    expect(second).toMatch(/^[\da-f-]{36}$/)
    expect(first).not.toBe(second)
  })

  it('strips queries, object IDs and capability tokens from route labels', () => {
    expect(normalizeWebRoute('/api/tracks/507f1f77bcf86cd799439011?query=private')).toBe('/api/tracks/:id')
    expect(normalizeWebRoute('/playlists/shared/abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG?token=private')).toBe('/playlists/shared/:id')
    expect(normalizeWebRoute('/api/tracks/search?query=private&cursor=abc')).toBe('/api/tracks/search')
    expect(normalizeWebRoute('/api/tracks/7')).toBe('/api/tracks/:id')
  })

  it('writes one JSON line without accepting unknown field shapes', () => {
    const stdout: string[] = []
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => { stdout.push(String(chunk)); return true }) as typeof process.stdout.write)
    writeWebLog('info', 'web.backend.request', {
      requestId: 'web-1',
      method: 'GET',
      route: '/api/tracks/:id',
      status: 200,
      durationMs: 12,
      token: { nested: 'never-serialized' },
    })
    const lines = stdout.join('').trim().split('\n')
    expect(lines).toHaveLength(1)
    const record = JSON.parse(lines[0]!) as Record<string, unknown>
    expect(record).toMatchObject({
      service: 'web',
      level: 'info',
      event: 'web.backend.request',
      requestId: 'web-1',
      method: 'GET',
      route: '/api/tracks/:id',
      status: 200,
      durationMs: 12,
    })
    expect(record).not.toHaveProperty('token')
  })
})
