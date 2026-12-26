import { afterEach, describe, expect, it, vi } from 'vitest'
import { onRequestError } from './instrumentation'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Next instrumentation request errors', () => {
  it('logs only safe error metadata and correlation ID, never messages or cookies', async () => {
    const stderr: string[] = []
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => { stderr.push(String(chunk)); return true }) as typeof process.stderr.write)
    const error = Object.assign(new Error('password=private-token person@example.test'), { digest: 'E123' })
    await onRequestError(
      error,
      {
        path: '/tracks/search?query=private',
        method: 'GET',
        headers: {
          cookie: 'gurach_session=private-session-secret',
          'x-request-id': 'web-error-123',
        },
      },
      {
        routerKind: 'App Router',
        routePath: '/tracks/[id]',
        routeType: 'render',
        renderSource: 'server-rendering',
        revalidateReason: undefined,
      },
    )
    const logged = stderr.join('')
    expect(logged).not.toContain('private')
    expect(logged).not.toContain('example.test')
    expect(logged).not.toContain('session')
    const record = JSON.parse(logged.trim()) as Record<string, unknown>
    expect(record).toMatchObject({
      service: 'web',
      event: 'web.request.error',
      requestId: 'web-error-123',
      method: 'GET',
      route: '/tracks/:id',
      errorName: 'Error',
      digest: 'E123',
      routeType: 'render',
    })
  })
})
