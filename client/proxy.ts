import { NextResponse, type NextRequest } from 'next/server'
import {
  applySecurityHeaders,
  buildContentSecurityPolicy,
  isSharedPlaylistPath,
  normalizePublicOrigin,
  resolveCspMode,
  resolveMediaOrigins,
} from '@/lib/security-headers'
import { REQUEST_ID_HEADER, normalizeWebRoute, resolveRequestId, writeWebLog } from '@/lib/server/observability'

export function proxy(request: NextRequest): NextResponse {
  const requestId = resolveRequestId(request.headers.get(REQUEST_ID_HEADER))
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64')
  const production = process.env.NODE_ENV === 'production'
  const appOrigin = normalizePublicOrigin(process.env.APP_ORIGIN, production)
  const mediaOrigins = resolveMediaOrigins({ appOrigin, env: process.env, production })
  const upgradeInsecureRequests = Boolean(appOrigin && new URL(appOrigin).protocol === 'https:')
  const mode = resolveCspMode()
  const sharedPath = isSharedPlaylistPath(request.nextUrl.pathname)
  const contentSecurityPolicy = buildContentSecurityPolicy({
    nonce,
    mediaOrigins,
    production,
    upgradeInsecureRequests,
  })

  const requestHeaders = new Headers(request.headers)
  requestHeaders.set(REQUEST_ID_HEADER, requestId)
  requestHeaders.set('x-nonce', nonce)
  // Next extracts the nonce from the request CSP and applies it to framework scripts.
  requestHeaders.set('Content-Security-Policy', contentSecurityPolicy)

  const response = NextResponse.next({ request: { headers: requestHeaders } })
  response.headers.set(REQUEST_ID_HEADER, requestId)
  applySecurityHeaders(response.headers, {
    nonce,
    mediaOrigins,
    production,
    upgradeInsecureRequests,
    mode,
    sharedPath,
  })
  if (!request.nextUrl.pathname.startsWith('/_next/')) {
    writeWebLog('info', 'web.request', {
      requestId,
      method: request.method,
      route: normalizeWebRoute(request.nextUrl.pathname),
    })
  }
  return response
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\.(?:svg|png|jpg|jpeg|gif|webp|avif|ico|css|js|map|woff2?|txt|xml)$).*)',
  ],
}
