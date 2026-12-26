export type CspMode = 'enforce' | 'report-only'

export const PERMISSIONS_POLICY =
  'camera=(), microphone=(), geolocation=(), payment=(), usb=(), magnetometer=(), gyroscope=(), accelerometer=(), interest-cohort=()'

export interface SecurityHeaderOptions {
  nonce: string
  apiOrigin?: string
  production?: boolean
  mode?: CspMode
  sharedPath?: boolean
}

function normalizeOrigin(raw: string | undefined, production: boolean): string | undefined {
  const configured = raw?.trim() || (production ? '' : 'http://localhost:5000')
  if (!configured) return undefined
  try {
    const url = new URL(configured)
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) return undefined
    return url.origin
  } catch {
    return undefined
  }
}

export function normalizeApiOrigin(
  raw: string | undefined = process.env.API_URL,
  production = process.env.NODE_ENV === 'production',
): string | undefined {
  return normalizeOrigin(raw, production)
}

export function resolveCspMode(
  raw: string | undefined = process.env.CSP_MODE ?? (process.env.CSP_REPORT_ONLY === 'true' ? 'report-only' : undefined),
): CspMode {
  return raw?.trim().toLowerCase() === 'report-only' ? 'report-only' : 'enforce'
}

export function buildContentSecurityPolicy({
  nonce,
  apiOrigin,
  production = process.env.NODE_ENV === 'production',
}: Pick<SecurityHeaderOptions, 'nonce' | 'apiOrigin' | 'production'>): string {
  const mediaOrigins = apiOrigin ? ` ${apiOrigin}` : ''
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${production ? '' : " 'unsafe-eval'"}`,
    // MUI/Emotion injects runtime style tags; Next also emits framework style tags.
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob:${mediaOrigins}`,
    `media-src 'self' blob:${mediaOrigins}`,
    "font-src 'self'",
    `connect-src 'self'${mediaOrigins}${production ? '' : ' ws: wss:'}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "manifest-src 'self'",
    ...(production ? ["upgrade-insecure-requests"] : []),
  ]
  return directives.join('; ')
}

export function applySecurityHeaders(
  headers: Headers,
  { nonce, apiOrigin, production = process.env.NODE_ENV === 'production', mode = 'enforce', sharedPath = false }: SecurityHeaderOptions,
): void {
  const csp = buildContentSecurityPolicy({ nonce, apiOrigin, production })
  headers.set('X-Content-Type-Options', 'nosniff')
  headers.set('Referrer-Policy', sharedPath ? 'no-referrer' : 'strict-origin-when-cross-origin')
  headers.set('X-Frame-Options', 'DENY')
  headers.set('Permissions-Policy', PERMISSIONS_POLICY)
  if (mode === 'report-only') headers.set('Content-Security-Policy-Report-Only', csp)
  else headers.set('Content-Security-Policy', csp)
  if (production) headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
  if (sharedPath) {
    headers.set('Cache-Control', 'private, no-store')
    headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive')
  }
}

export function isSharedPlaylistPath(pathname: string): boolean {
  return /^\/(?:api\/)?playlists\/shared(?:\/|$)/.test(pathname)
}
