import { afterEach, expect, it, vi } from 'vitest'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

vi.mock('server-only', () => ({}))
const { loadClientSecretRing, matchesClientSecret } = await import('./secrets')

const tempDirs: string[] = []
afterEach(() => {
  vi.unstubAllEnvs()
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

it('loads a bounded two-version ring for allowed web secrets and rejects insecure files', () => {
  const oldSecret = 'a'.repeat(40)
  const newSecret = 'b'.repeat(40)
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gurach-client-secret-'))
  tempDirs.push(dir)
  chmodSync(dir, 0o700)
  const current = path.join(dir, 'cache.secret')
  const previous = path.join(dir, 'cache.previous')
  writeFileSync(current, newSecret, { mode: 0o600 })
  writeFileSync(previous, oldSecret, { mode: 0o600 })
  vi.stubEnv('CACHE_EVENT_SECRET_FILE', current)
  vi.stubEnv('CACHE_EVENT_SECRET_PREVIOUS_FILE', previous)

  const ring = loadClientSecretRing('CACHE_EVENT_SECRET')
  expect(ring).toEqual([newSecret, oldSecret])
  expect(matchesClientSecret(ring, oldSecret)).toBe(true)
  expect(matchesClientSecret([newSecret], oldSecret)).toBe(false)
  expect(() => loadClientSecretRing('MONGODB_URI')).toThrow(/web role/)

  chmodSync(current, 0o640)
  expect(() => loadClientSecretRing('CACHE_EVENT_SECRET')).toThrow(/group or other/)
})

it('rejects previous-only configuration and invalid secret shapes', () => {
  vi.stubEnv('BFF_PROXY_SECRET', '')
  vi.stubEnv('BFF_PROXY_SECRET_PREVIOUS', 'a'.repeat(40))
  expect(() => loadClientSecretRing('BFF_PROXY_SECRET')).toThrow(/requires a current/)
  vi.stubEnv('BFF_PROXY_SECRET', 'short')
  vi.stubEnv('BFF_PROXY_SECRET_PREVIOUS', '')
  expect(() => loadClientSecretRing('BFF_PROXY_SECRET')).toThrow(/32–256/)
})
