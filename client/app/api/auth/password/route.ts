import { readBoundedJson } from '@/lib/server/bounded-json'
import { proxySessionBackend, sessionCookieName, sessionCookieOptions } from '@/lib/server/session'
import { checkBrowserMutation } from '@/lib/server/csrf'
import { apiErrorResponse } from '@/lib/server/api-error-response'
import { cookies } from 'next/headers'

export async function POST(request: Request) {
  const rejected = checkBrowserMutation(request)
  if (rejected) return rejected
  let body: unknown
  try { body = await readBoundedJson(request, 4096) } catch { return apiErrorResponse(400, 'VALIDATION_ERROR', 'Invalid password body') }
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || !('currentPassword' in body) || typeof body.currentPassword !== 'string' || body.currentPassword.length > 512
    || !('newPassword' in body) || typeof body.newPassword !== 'string' || body.newPassword.length > 512
    || ('code' in body && (typeof body.code !== 'string' || body.code.length > 64))) {
    return apiErrorResponse(400, 'VALIDATION_ERROR', 'Invalid password change format')
  }
  const payload = 'code' in body && typeof body.code === 'string'
    ? { currentPassword: body.currentPassword, newPassword: body.newPassword, code: body.code }
    : { currentPassword: body.currentPassword, newPassword: body.newPassword }
  const response = await proxySessionBackend('/auth/password', {
    method: 'POST', signal: request.signal,
    headers: { 'content-type': 'application/json', 'x-request-id': request.headers.get('x-request-id') ?? '' },
    body: JSON.stringify(payload),
  })
  if (response.ok) {
    ;(await cookies()).set(sessionCookieName(), '', { ...sessionCookieOptions(), expires: new Date(0), maxAge: 0 })
    return new Response(null, { status: 204, headers: { 'Cache-Control': 'private, no-store' } })
  }
  return response
}
