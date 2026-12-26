import { proxySessionBackend, sessionCookieName, sessionCookieOptions } from '@/lib/server/session'
import { checkBrowserMutation } from '@/lib/server/csrf'
import { cookies } from 'next/headers'

export async function POST(request: Request) {
  const rejected = checkBrowserMutation(request)
  if (rejected) return rejected
  const response = await proxySessionBackend('/auth/logout-all', { method: 'POST', signal: request.signal })
  if (!response.ok && response.status !== 401) return response
  ;(await cookies()).set(sessionCookieName(), '', { ...sessionCookieOptions(), expires: new Date(0), maxAge: 0 })
  return new Response(null, { status: 204, headers: { 'Cache-Control': 'private, no-store' } })
}
