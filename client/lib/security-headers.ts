export type CspMode = 'enforce' | 'report-only'

export const PERMISSIONS_POLICY =
  'camera=(), microphone=(), geolocation=(), payment=(), usb=(), magnetometer=(), gyroscope=(), accelerometer=(), interest-cohort=()'

const HTTP_PROTOCOLS = new Set(['http:', 'https:'])
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])
const LOOPBACK_MEDIA_SOURCES = ['http://127.0.0.1:*', 'http://localhost:*']

export interface SecurityHeaderOptions {
  nonce: string
  appOrigin?: string
  mediaOrigins?: readonly string[]
  production?: boolean
  upgradeInsecureRequests?: boolean
  mode?: CspMode
  sharedPath?: boolean
}

function normalizeOrigin(raw: string | undefined): string | undefined {
  const configured = raw?.trim()
  if (!configured) return undefined
  try {
    const url = new URL(configured)
    if (!HTTP_PROTOCOLS.has(url.protocol) || !url.hostname || url.username || url.password) return undefined
    return url.origin
  } catch {
    return undefined
  }
}

function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase())
}

/** Browser-facing origin; never read API_URL here. */
export function normalizePublicOrigin(
  raw: string | undefined = process.env.APP_ORIGIN,
  production = process.env.NODE_ENV === 'production',
): string | undefined {
  return normalizeOrigin(raw?.trim() || (production ? '' : 'http://localhost:3000'))
}

function isPublicMediaSource(source: string): boolean {
  if (LOOPBACK_MEDIA_SOURCES.includes(source)) return true
  const origin = normalizeOrigin(source)
  if (!origin || origin !== source) return false
  const hostname = new URL(origin).hostname.toLowerCase()
  // Docker/compose service names such as "api" or "client" are internal names.
  return hostname.includes('.') || isLoopbackHost(hostname)
}

function cleanMediaSources(values: readonly string[] | undefined): string[] {
  const result: string[] = []
  for (const value of values ?? []) {
    const source = typeof value === 'string' ? value.trim() : ''
    if (!source || !isPublicMediaSource(source) || result.includes(source)) continue
    result.push(source)
  }
  return result
}

/**
 * Public origins the browser may load audio/artwork from. API_URL is only used
 * when it is an explicit loopback address and the app itself runs on HTTP
 * loopback (local dev / direct-loopback stand); internal service names never
 * enter the policy. The ingress/stand TLS mode is same-origin via 'self' or an
 * explicit public media address.
 */
export function resolveMediaOrigins({
  appOrigin = normalizePublicOrigin(),
  env = process.env,
  production = process.env.NODE_ENV === 'production',
}: {
  appOrigin?: string
  env?: Readonly<Record<string, string | undefined>>
  production?: boolean
} = {}): string[] {
  const app = normalizeOrigin(appOrigin)
  const origins = new Set<string>()

  for (const raw of [env.MEDIA_PUBLIC_URL, env.PUBLIC_URL]) {
    const origin = normalizeOrigin(raw)
    if (origin && isPublicMediaSource(origin)) origins.add(origin)
  }

  if (app) {
    const appUrl = new URL(app)
    if (appUrl.protocol === 'http:' && isLoopbackHost(appUrl.hostname)) {
      const configuredApi = env.API_URL?.trim() || (production ? undefined : 'http://localhost:5000')
      const apiOrigin = normalizeOrigin(configuredApi)
      if (apiOrigin && isLoopbackHost(new URL(apiOrigin).hostname)) origins.add(apiOrigin)
      else if (origins.size === 0) for (const source of LOOPBACK_MEDIA_SOURCES) origins.add(source)
    }
    origins.delete(appUrl.origin)
  }
  return [...origins]
}

export function resolveCspMode(
  raw: string | undefined = process.env.CSP_MODE ?? (process.env.CSP_REPORT_ONLY === 'true' ? 'report-only' : undefined),
): CspMode {
  return raw?.trim().toLowerCase() === 'report-only' ? 'report-only' : 'enforce'
}

export function buildContentSecurityPolicy({
  nonce,
  mediaOrigins = [],
  production = process.env.NODE_ENV === 'production',
  upgradeInsecureRequests = false,
}: Pick<SecurityHeaderOptions, 'nonce' | 'mediaOrigins' | 'production' | 'upgradeInsecureRequests'>): string {
  const media = cleanMediaSources(mediaOrigins)
  const mediaOriginsDirective = media.length ? ` ${media.join(' ')}` : ''
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${production ? '' : " 'unsafe-eval'"}`,
    // MUI/Emotion injects runtime style tags; Next also emits framework style tags.
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob:${mediaOriginsDirective}`,
    `media-src 'self' blob:${mediaOriginsDirective}`,
    "font-src 'self'",
    `connect-src 'self'${mediaOriginsDirective}${production ? '' : ' ws: wss:'}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "manifest-src 'self'",
    ...(upgradeInsecureRequests ? ["upgrade-insecure-requests"] : []),
  ]
  return directives.join('; ')
}

export function applySecurityHeaders(
  headers: Headers,
  {
    nonce,
    mediaOrigins = [],
    production = process.env.NODE_ENV === 'production',
    upgradeInsecureRequests = false,
    mode = 'enforce',
    sharedPath = false,
  }: SecurityHeaderOptions,
): void {
  const csp = buildContentSecurityPolicy({ nonce, mediaOrigins, production, upgradeInsecureRequests })
  headers.set('X-Content-Type-Options', 'nosniff')
  headers.set('Referrer-Policy', sharedPath ? 'no-referrer' : 'strict-origin-when-cross-origin')
  headers.set('X-Frame-Options', 'DENY')
  headers.set('Permissions-Policy', PERMISSIONS_POLICY)
  if (mode === 'report-only') headers.set('Content-Security-Policy-Report-Only', csp)
  else headers.set('Content-Security-Policy', csp)
  // HSTS belongs to the ingress only after explicit domain approval (PROD-05).
  if (sharedPath) {
    headers.set('Cache-Control', 'private, no-store')
    headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive')
  }
}

export function isSharedPlaylistPath(pathname: string): boolean {
  return /^\/(?:api\/)?playlists\/shared(?:\/|$)/.test(pathname)
}
