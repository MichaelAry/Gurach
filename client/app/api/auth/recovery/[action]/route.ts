import { proxyBackend } from '@/lib/server/backend'
import { cookies } from 'next/headers'
import { sessionCookieName, sessionCookieOptions } from '@/lib/server/session'
import { proxySessionBackend } from '@/lib/server/session'
import { checkBrowserMutation } from '@/lib/server/csrf'
import { readBoundedJson } from '@/lib/server/bounded-json'
import { privateApiErrorResponse } from '@/lib/server/api-error-response'

export async function POST(request: Request, context: { params: Promise<{ action: string }> }) {
  const rejected = checkBrowserMutation(request)
  if (rejected) return rejected
  const { action } = await context.params
  if (!['request', 'channel', 'verify', 'reset'].includes(action)) return privateApiErrorResponse(404, 'NOT_FOUND', 'Unknown recovery action')
  let body: unknown
  try { body = await readBoundedJson(request, 4096) } catch { return privateApiErrorResponse(400, 'VALIDATION_ERROR', 'Invalid recovery request') }
  const init = { method: 'POST', signal: request.signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
  const response = action === 'channel'
    ? await proxySessionBackend('/auth/recovery/channel', init)
    : await proxyBackend(`/auth/recovery/${action}`, init)
  response.headers.set('Cache-Control', 'private, no-store')
  if (response.ok && (action === 'reset' || action === 'verify')) {
    ;(await cookies()).set(sessionCookieName(), '', { ...sessionCookieOptions(), expires: new Date(0), maxAge: 0 })
  }
  return response
}
