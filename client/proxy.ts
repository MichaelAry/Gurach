import { NextResponse, type NextRequest } from 'next/server'
import { REQUEST_ID_HEADER, normalizeWebRoute, resolveRequestId, writeWebLog } from '@/lib/server/observability'

export function proxy(request: NextRequest): NextResponse {
  const requestId = resolveRequestId(request.headers.get(REQUEST_ID_HEADER))
  const requestHeaders = new Headers(request.headers)
  requestHeaders.set(REQUEST_ID_HEADER, requestId)
  const response = NextResponse.next({ request: { headers: requestHeaders } })
  response.headers.set(REQUEST_ID_HEADER, requestId)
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
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|avif|ico|css|js|map|woff2?|txt|xml)$).*)',
  ],
}
