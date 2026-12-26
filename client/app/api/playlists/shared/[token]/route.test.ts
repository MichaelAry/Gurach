import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
const { proxyBackend, proxySessionBackend } = vi.hoisted(() => ({ proxyBackend: vi.fn(), proxySessionBackend: vi.fn() }))
vi.mock('@/lib/server/backend', () => ({ proxyBackend }))
vi.mock('@/lib/server/session', () => ({ proxySessionBackend }))
import { GET } from './route'

const token = 'a'.repeat(43)
const context = { params: Promise.resolve({ token }) }
beforeEach(() => { vi.clearAllMocks() })
afterEach(() => { vi.unstubAllEnvs() })

it('serves read-only shared playlists with no-referrer/no-store and never exposes session auth', async () => {
  proxyBackend.mockResolvedValue(Response.json({ id: 'p', entries: [] }))
  const response = await GET(new Request(`https://app.example/api/playlists/shared/${token}`), context)
  expect(response.status).toBe(200)
  expect(proxyBackend.mock.calls[0][0]).toBe(`/playlists/shared/${token}`)
  expect(proxyBackend.mock.calls[0][1]).toMatchObject({ method: 'GET' })
  expect(proxyBackend.mock.calls[0][2]).toBeUndefined()
  expect(proxySessionBackend).not.toHaveBeenCalled()
  expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  expect(response.headers.get('Referrer-Policy')).toBe('no-referrer')
  expect(await response.text()).not.toContain(token)
})

it('rejects malformed tokens and query parameters before forwarding', async () => {
  expect((await GET(new Request('https://app.example/api/playlists/shared/bad'), { params: Promise.resolve({ token: 'bad' }) })).status).toBe(400)
  expect((await GET(new Request(`https://app.example/api/playlists/shared/${token}?callback=x`), context)).status).toBe(400)
  expect(proxyBackend).not.toHaveBeenCalled()
})
