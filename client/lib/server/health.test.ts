import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

vi.mock('server-only', () => ({}))

const { checkClientReadiness, resolveClientHealthConfig } = await import('./health')

const validProductionEnv: NodeJS.ProcessEnv = {
  NODE_ENV: 'production',
  API_URL: 'http://api:5000',
  APP_ORIGIN: 'http://127.0.0.1:3100',
  CACHE_EVENT_SECRET: 'c'.repeat(43),
  BFF_PROXY_SECRET: 'b'.repeat(43),
  EDGE_PROXY_SECRET: 'e'.repeat(43),
}

describe('client readiness configuration', () => {
  it('accepts an explicit production configuration', () => {
    expect(resolveClientHealthConfig(validProductionEnv)).toMatchObject({
      ok: true,
      config: { apiUrl: 'http://api:5000', appOrigin: 'http://127.0.0.1:3100', production: true },
    })
  })

  it.each([
    [{ ...validProductionEnv, API_URL: '' }, 'API_URL'],
    [{ ...validProductionEnv, API_URL: 'ftp://api' }, 'API_URL'],
    [{ ...validProductionEnv, APP_ORIGIN: 'http://127.0.0.1:3100/' }, 'APP_ORIGIN'],
    [{ ...validProductionEnv, APP_ORIGIN: undefined }, 'APP_ORIGIN'],
    [{ ...validProductionEnv, CACHE_EVENT_SECRET: undefined }, 'CACHE_EVENT_SECRET'],
    [{ ...validProductionEnv, BFF_PROXY_SECRET: undefined }, 'BFF_PROXY_SECRET'],
    [{ ...validProductionEnv, EDGE_PROXY_SECRET: 'short' }, 'Secret configuration'],
    [{ ...validProductionEnv, CACHE_EVENT_SECRET: undefined, CACHE_EVENT_SECRET_PREVIOUS: 'c'.repeat(43) }, 'Secret configuration'],
    [{ ...validProductionEnv, PUBLIC_REGISTRATION_ENABLED: 'yes' }, 'PUBLIC_REGISTRATION_ENABLED'],
  ])('rejects incomplete or inconsistent configuration %#', (environment, expected) => {
    const result = resolveClientHealthConfig(environment)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toContain(expected)
  })

  it('requires the API readiness endpoint to answer ok', async () => {
    const fetchMock = vi.fn()
    fetchMock.mockResolvedValueOnce(Response.json({ status: 'ok' }))
    await expect(checkClientReadiness(fetchMock, validProductionEnv)).resolves.toBe(true)

    fetchMock.mockResolvedValueOnce(Response.json({ status: 'unavailable' }, { status: 503 }))
    await expect(checkClientReadiness(fetchMock, validProductionEnv)).resolves.toBe(false)

    fetchMock.mockResolvedValueOnce(Response.json({ status: 'other' }))
    await expect(checkClientReadiness(fetchMock, validProductionEnv)).resolves.toBe(false)

    fetchMock.mockRejectedValueOnce(new Error('network down'))
    await expect(checkClientReadiness(fetchMock, validProductionEnv)).resolves.toBe(false)

    const [, init] = fetchMock.mock.calls[0]
    expect(fetchMock.mock.calls[0][0]).toBe('http://api:5000/health/ready')
    expect(init.cache).toBe('no-store')
  })
})

describe('file and rotation secret sources', () => {
  it('accepts private secret files and a current+previous rotation window', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'gurach-health-secrets-'))
    try {
      const cacheFile = path.join(dir, 'cache')
      const previousFile = path.join(dir, 'cache-previous')
      const bffFile = path.join(dir, 'bff')
      const edgeFile = path.join(dir, 'edge')
      await Promise.all([
        writeFile(cacheFile, `${'c'.repeat(43)}\n`, { mode: 0o600 }),
        writeFile(previousFile, `${'p'.repeat(43)}\n`, { mode: 0o600 }),
        writeFile(bffFile, `${'b'.repeat(43)}\n`, { mode: 0o600 }),
        writeFile(edgeFile, `${'e'.repeat(43)}\n`, { mode: 0o600 }),
      ])
      const environment: NodeJS.ProcessEnv = {
        NODE_ENV: 'production',
        API_URL: 'http://api:5000',
        APP_ORIGIN: 'http://127.0.0.1:3100',
        CACHE_EVENT_SECRET_FILE: cacheFile,
        CACHE_EVENT_SECRET_PREVIOUS_FILE: previousFile,
        BFF_PROXY_SECRET_FILE: bffFile,
        EDGE_PROXY_SECRET_FILE: edgeFile,
      }
      expect(resolveClientHealthConfig(environment)).toMatchObject({ ok: true })
      const previousOnly: NodeJS.ProcessEnv = { ...environment, CACHE_EVENT_SECRET_FILE: undefined }
      expect(resolveClientHealthConfig(previousOnly)).toMatchObject({ ok: false })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
