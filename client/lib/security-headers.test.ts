import { describe, expect, it } from 'vitest'
import {
  applySecurityHeaders,
  buildContentSecurityPolicy,
  isSharedPlaylistPath,
  normalizePublicOrigin,
  PERMISSIONS_POLICY,
  resolveCspMode,
  resolveMediaOrigins,
} from './security-headers'

const nonce = 'dGVzdC1ub25jZQ=='

describe('browser security policy', () => {
  it('builds an enforced HTTPS production CSP without app-layer HSTS or internal origins', () => {
    const mediaOrigins = resolveMediaOrigins({
      appOrigin: 'https://app.example.test',
      env: { API_URL: 'http://api:5000', MEDIA_PUBLIC_URL: 'https://media.example.test' },
      production: true,
    })
    expect(mediaOrigins).toEqual(['https://media.example.test'])
    const csp = buildContentSecurityPolicy({ nonce, mediaOrigins, production: true, upgradeInsecureRequests: true })
    expect(csp).toContain("default-src 'self'")
    expect(csp).toContain(`script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`)
    expect(csp).not.toContain("'unsafe-eval'")
    expect(csp).not.toContain("script-src 'self' 'unsafe-inline'")
    expect(csp).toContain("style-src 'self' 'unsafe-inline'")
    expect(csp).toContain("font-src 'self'")
    expect(csp).toContain("img-src 'self' data: blob: https://media.example.test")
    expect(csp).toContain("media-src 'self' blob: https://media.example.test")
    expect(csp).toContain("connect-src 'self' https://media.example.test")
    expect(csp).not.toContain('http://api:5000')
    expect(csp).toContain("worker-src 'self' blob:")
    expect(csp).toContain("object-src 'none'")
    expect(csp).toContain("base-uri 'self'")
    expect(csp).toContain("form-action 'self'")
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).toContain('upgrade-insecure-requests')
  })

  it('keeps HTTP direct-loopback stand CSP without upgrade-insecure-requests or internal upstream', () => {
    const appOrigin = 'http://127.0.0.1:15000'
    const mediaOrigins = resolveMediaOrigins({ appOrigin, env: { API_URL: 'http://api:5000' }, production: true })
    expect(mediaOrigins).toEqual(['http://127.0.0.1:*', 'http://localhost:*'])
    expect(mediaOrigins.join(' ')).not.toContain('api:5000')
    const csp = buildContentSecurityPolicy({ nonce, mediaOrigins, production: true, upgradeInsecureRequests: false })
    expect(csp).not.toContain('upgrade-insecure-requests')
    expect(csp).not.toContain('http://api:5000')
    expect(csp).toContain("img-src 'self' data: blob: http://127.0.0.1:* http://localhost:*")
    expect(csp).toContain("media-src 'self' blob: http://127.0.0.1:* http://localhost:*")
    expect(csp).toContain("connect-src 'self' http://127.0.0.1:* http://localhost:*")

    const devCsp = buildContentSecurityPolicy({
      nonce,
      mediaOrigins: resolveMediaOrigins({ appOrigin: 'http://localhost:3000', env: {}, production: false }),
      production: false,
      upgradeInsecureRequests: false,
    })
    expect(devCsp).toContain("'unsafe-eval'")
    expect(devCsp).toContain('ws: wss:')
    expect(devCsp).toContain('http://localhost:5000')
    expect(devCsp).not.toContain('upgrade-insecure-requests')
  })

  it('never derives CSP media/connect sources from an internal API_URL', () => {
    expect(resolveMediaOrigins({
      appOrigin: 'https://app.example.test',
      env: { API_URL: 'http://api:5000', PUBLIC_URL: 'http://api:5000' },
      production: true,
    })).toEqual([])
    expect(resolveMediaOrigins({
      appOrigin: 'http://127.0.0.1:15000',
      env: { API_URL: 'http://api:5000', PUBLIC_URL: 'http://client:3000' },
      production: true,
    })).toEqual(['http://127.0.0.1:*', 'http://localhost:*'])
    expect(resolveMediaOrigins({
      appOrigin: 'http://localhost:3000',
      env: { API_URL: 'http://localhost:5000' },
      production: false,
    })).toEqual(['http://localhost:5000'])
    expect(resolveMediaOrigins({
      appOrigin: 'https://app.example.test',
      env: { PUBLIC_URL: 'https://public-api.example.test/base' },
      production: true,
    })).toEqual(['https://public-api.example.test'])
  })

  it('sets enforced and report-only headers without HSTS or unsafe production scripts', () => {
    const enforced = new Headers()
    applySecurityHeaders(enforced, {
      nonce,
      mediaOrigins: ['https://media.example.test'],
      production: true,
      upgradeInsecureRequests: true,
      mode: 'enforce',
    })
    expect(enforced.get('Content-Security-Policy')).toContain("frame-ancestors 'none'")
    expect(enforced.get('Content-Security-Policy')).toContain('upgrade-insecure-requests')
    expect(enforced.has('Content-Security-Policy-Report-Only')).toBe(false)
    expect(enforced.get('X-Content-Type-Options')).toBe('nosniff')
    expect(enforced.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin')
    expect(enforced.get('X-Frame-Options')).toBe('DENY')
    expect(enforced.get('Permissions-Policy')).toBe(PERMISSIONS_POLICY)
    expect(enforced.get('Permissions-Policy')).toContain('camera=()')
    expect(enforced.get('Permissions-Policy')).toContain('microphone=()')
    expect(enforced.get('Permissions-Policy')).toContain('geolocation=()')
    expect(enforced.has('Strict-Transport-Security')).toBe(false)

    const directLoopback = new Headers()
    applySecurityHeaders(directLoopback, {
      nonce,
      mediaOrigins: ['http://127.0.0.1:*', 'http://localhost:*'],
      production: true,
      upgradeInsecureRequests: false,
    })
    expect(directLoopback.get('Content-Security-Policy')).not.toContain('upgrade-insecure-requests')
    expect(directLoopback.has('Strict-Transport-Security')).toBe(false)

    const reportOnly = new Headers()
    applySecurityHeaders(reportOnly, { nonce, production: false, mode: 'report-only' })
    expect(reportOnly.has('Content-Security-Policy')).toBe(false)
    expect(reportOnly.get('Content-Security-Policy-Report-Only')).toContain(`'nonce-${nonce}'`)
    expect(reportOnly.has('Strict-Transport-Security')).toBe(false)
  })

  it('keeps shared playlist tokens out of referrers and shared caches', () => {
    for (const path of ['/playlists/shared/abc', '/api/playlists/shared/abc', '/playlists/shared']) {
      expect(isSharedPlaylistPath(path)).toBe(true)
    }
    expect(isSharedPlaylistPath('/playlists')).toBe(false)
    expect(isSharedPlaylistPath('/playlists/sharedness')).toBe(false)

    const headers = new Headers()
    applySecurityHeaders(headers, { nonce, production: true, sharedPath: true })
    expect(headers.get('Referrer-Policy')).toBe('no-referrer')
    expect(headers.get('Cache-Control')).toBe('private, no-store')
    expect(headers.get('X-Robots-Tag')).toBe('noindex, nofollow, noarchive')
  })

  it('reads explicit CSP mode and validates public app origins', () => {
    expect(resolveCspMode(undefined)).toBe('enforce')
    expect(resolveCspMode('enforce')).toBe('enforce')
    expect(resolveCspMode('report-only')).toBe('report-only')
    expect(resolveCspMode(' REPORT-ONLY ')).toBe('report-only')
    expect(resolveCspMode('anything-else')).toBe('enforce')
    expect(normalizePublicOrigin('https://app.example.test/path', true)).toBe('https://app.example.test')
    expect(normalizePublicOrigin('http://127.0.0.1:15000', true)).toBe('http://127.0.0.1:15000')
    expect(normalizePublicOrigin('https://user:secret@app.example.test', true)).toBeUndefined()
    expect(normalizePublicOrigin('javascript:alert(1)', true)).toBeUndefined()
    expect(normalizePublicOrigin(undefined, false)).toBe('http://localhost:3000')
    expect(normalizePublicOrigin(undefined, true)).toBeUndefined()
  })
})
