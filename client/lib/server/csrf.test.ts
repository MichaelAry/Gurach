import { afterEach, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
import { checkBrowserMutation } from './csrf'

afterEach(() => { vi.unstubAllEnvs() })

it('requires the exact configured Origin and mutation marker', () => {
  vi.stubEnv('APP_ORIGIN', 'https://app.example')
  const checked = (headers: Record<string, string>) => checkBrowserMutation(new Request('https://app.example/api/queue', {
    method: 'PUT', headers: { 'content-type': 'application/json', ...headers },
  }))
  expect(checked({ origin: 'https://app.example', 'x-gurach-request': '1' })).toBeNull()
  expect(checked({ origin: 'https://app.example', 'X-Gurach-Request': '1' })).toBeNull()
  const rejectedHeaders: Record<string, string>[] = [
    {},
    { origin: 'https://app.example' },
    { origin: 'https://app.example', 'x-gurach-request': '0' },
    { origin: 'https://app.example.evil', 'x-gurach-request': '1' },
    { origin: 'https://app.example/', 'x-gurach-request': '1' },
    { origin: 'http://app.example', 'x-gurach-request': '1' },
    { origin: 'null', 'x-gurach-request': '1' },
    { origin: '*', 'x-gurach-request': '1' },
  ]
  for (const headers of rejectedHeaders) {
    expect(checked(headers)?.status).toBe(403)
  }
})

it('fails closed when APP_ORIGIN is missing in production or malformed', () => {
  vi.stubEnv('APP_ORIGIN', '')
  vi.stubEnv('NODE_ENV', 'production')
  expect(checkBrowserMutation(new Request('https://app.example/api/queue', {
    method: 'PUT', headers: { origin: 'https://app.example', 'x-gurach-request': '1' },
  }))?.status).toBe(503)

  for (const configured of ['https://app.example/', 'https://app.example/path', 'https://user:pass@app.example', 'javascript:alert(1)', '*']) {
    vi.stubEnv('APP_ORIGIN', configured)
    expect(checkBrowserMutation(new Request('https://app.example/api/queue', {
      method: 'PUT', headers: { origin: 'https://app.example', 'x-gurach-request': '1' },
    }))?.status).toBe(503)
  }
})
