import { afterEach, expect, it, vi } from 'vitest'
import { connection } from 'next/server'
import { getViewerSession } from './session'

vi.mock('server-only', () => ({}))
vi.mock('next/server', () => ({ connection: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: async () => new Map() }))

afterEach(() => vi.unstubAllGlobals())

it('waits for incoming requests and gives each anonymous session lookup its own ID', async () => {
  const request = Promise.withResolvers<void>()
  vi.mocked(connection).mockReturnValue(request.promise)
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 401 })))

  const lookups = Promise.all([getViewerSession(), getViewerSession()])
  await new Promise<void>(resolve => setImmediate(resolve))
  expect(fetch).not.toHaveBeenCalled()

  request.resolve()
  expect(await lookups).toEqual([null, null])
  const ids = vi.mocked(fetch).mock.calls.map(([, init]) => new Headers(init?.headers).get('x-request-id'))
  expect(ids).toHaveLength(2)
  expect(ids[0]).toBeTruthy()
  expect(ids[1]).toBeTruthy()
  expect(ids[1]).not.toBe(ids[0])
})
