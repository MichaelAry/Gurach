import { describe, expect, it } from 'vitest'
import {
  applySecurityHeaders,
  buildContentSecurityPolicy,
  isSharedPlaylistPath,
  normalizeApiOrigin,
  PERMISSIONS_POLICY,
  resolveCspMode,
} from './security-headers'

const nonce = 'dGVzdC1ub25jZQ=='

describe('browser security policy', () => {
  it('builds an enforced production CSP compatible with Next, MUI, local fonts, blob media and workers', () => {
    const csp = buildContentSecurityPolicy({ nonce, apiOrigin: 'https://api.example.test', production: true })
    expect(csp).toContain("default-src 'self'")
    expect(csp).toContain(`script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`)
    expect(csp).not.toContain("'unsafe-eval'")
    expect(csp).not.toContain("script-src 'self' 'unsafe-inline'")
    expect(csp).toContain("style-src 'self' 'unsafe-inline'")
    expect(csp).toContain("font-src 'self'")
    expect(csp).toContain("img-src 'self' data: blob: https://api.example.test")
    expect(csp).toContain("media-src 'self' blob: https://api.example.test")
    expect(csp).toContain("connect-src 'self' https://api.example.test")
    expect(csp).toContain("worker-src 'self' blob:")
    expect(csp).toContain("object-src 'none'")
    expect(csp).toContain("base-uri 'self'")
    expect(csp).toContain("form-action 'self'")
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).toContain('upgrade-insecure-requests')
  })

  it('allows development HMR/eval without weakening production', () => {
    const csp = buildContentSecurityPolicy({ nonce, apiOrigin: 'http://localhost:5000', production: false })
    expect(csp).toContain("'unsafe-eval'")
    expect(csp).toContain('ws: wss:')
    expect(csp).not.toContain('upgrade-insecure-requests')
  })

  it('sets enforced and report-only headers plus baseline defenses', () => {
    const enforced = new Headers()
    applySecurityHeaders(enforced, { nonce, apiOrigin: 'https://api.example.test', production: true, mode: 'enforce' })
    expect(enforced.get('Content-Security-Policy')).toContain("frame-ancestors 'none'")
    expect(enforced.has('Content-Security-Policy-Report-Only')).toBe(false)
    expect(enforced.get('X-Content-Type-Options')).toBe('nosniff')
    expect(enforced.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin')
    expect(enforced.get('X-Frame-Options')).toBe('DENY')
    expect(enforced.get('Permissions-Policy')).toBe(PERMISSIONS_POLICY)
    expect(enforced.get('Permissions-Policy')).toContain('camera=()')
    expect(enforced.get('Permissions-Policy')).toContain('microphone=()')
    expect(enforced.get('Permissions-Policy')).toContain('geolocation=()')
    expect(enforced.get('Strict-Transport-Security')).toBe('max-age=31536000; includeSubDomains')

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

  it('reads explicit CSP mode and rejects malformed media origins', () => {
    expect(resolveCspMode(undefined)).toBe('enforce')
    expect(resolveCspMode('enforce')).toBe('enforce')
    expect(resolveCspMode('report-only')).toBe('report-only')
    expect(resolveCspMode(' REPORT-ONLY ')).toBe('report-only')
    expect(resolveCspMode('anything-else')).toBe('enforce')
    expect(normalizeApiOrigin('https://api.example.test/base', true)).toBe('https://api.example.test')
    expect(normalizeApiOrigin('http://localhost:5000', false)).toBe('http://localhost:5000')
    expect(normalizeApiOrigin('https://user:secret@api.example.test', true)).toBeUndefined()
    expect(normalizeApiOrigin('javascript:alert(1)', true)).toBeUndefined()
    expect(normalizeApiOrigin(undefined, false)).toBe('http://localhost:5000')
    expect(normalizeApiOrigin(undefined, true)).toBeUndefined()
  })
})
