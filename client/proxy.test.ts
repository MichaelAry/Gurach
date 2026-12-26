import { afterEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { proxy } from './proxy'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Next request correlation proxy', () => {
  it('injects a valid request ID into the forwarded request and returns it to the client', () => {
    vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    const request = new NextRequest('https://app.example/tracks?query=private', {
      headers: { 'x-request-id': 'web-request-123' },
    })
    const response = proxy(request)
    expect(response.headers.get('x-request-id')).toBe('web-request-123')
    expect(response.headers.get('x-middleware-request-x-request-id')).toBe('web-request-123')
  })

  it('replaces an invalid incoming ID and never logs the query string', () => {
    const stdout: string[] = []
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => { stdout.push(String(chunk)); return true }) as typeof process.stdout.write)
    const request = new NextRequest('https://app.example/playlists/shared/secret-token-abcdefghijklmnop?token=private', {
      headers: { 'x-request-id': 'bad id' },
    })
    const response = proxy(request)
    const requestId = response.headers.get('x-request-id')
    expect(requestId).toMatch(/^[\da-f-]{36}$/)
    expect(response.headers.get('x-middleware-request-x-request-id')).toBe(requestId)
    const logged = stdout.join('')
    expect(logged).not.toContain('secret-token')
    expect(logged).not.toContain('private')
    expect(JSON.parse(logged.trim())).toMatchObject({
      service: 'web',
      event: 'web.request',
      requestId,
      route: '/playlists/shared/:id',
    })
  })
})
