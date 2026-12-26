import { readBoundedJson } from '@/lib/server/bounded-json'
import { proxySessionBackend } from '@/lib/server/session'
import { checkBrowserMutation } from '@/lib/server/csrf'
import { apiErrorResponse } from '@/lib/server/api-error-response'

export async function POST(request: Request) {
  const rejected = checkBrowserMutation(request)
  if (rejected) return rejected
  let body: unknown
  try { body = await readBoundedJson(request, 4096) } catch { return apiErrorResponse(400, 'VALIDATION_ERROR', 'Invalid confirmation body') }
  if (!body || typeof body !== 'object' || Array.isArray(body) || !('password' in body) || typeof body.password !== 'string'
    || body.password.length > 512 || ('code' in body && (typeof body.code !== 'string' || body.code.length > 64))) {
    return apiErrorResponse(400, 'VALIDATION_ERROR', 'Invalid confirmation format')
  }
  const payload = 'code' in body && typeof body.code === 'string'
    ? { password: body.password, code: body.code }
    : { password: body.password }
  const response = await proxySessionBackend('/auth/confirm', {
    method: 'POST', signal: request.signal,
    headers: { 'content-type': 'application/json', 'x-request-id': request.headers.get('x-request-id') ?? '' },
    body: JSON.stringify(payload),
  })
  response.headers.set('Cache-Control', 'private, no-store')
  return response
}
