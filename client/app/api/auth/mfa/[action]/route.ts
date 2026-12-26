import { readBoundedJson } from '@/lib/server/bounded-json'
import { proxyBackend } from '@/lib/server/backend'
import { proxySessionBackend } from '@/lib/server/session'
import { checkBrowserMutation } from '@/lib/server/csrf'
import { apiErrorResponse } from '@/lib/server/api-error-response'
import { completeLoginResponse } from '@/lib/server/auth-session'

const ACTIONS = new Set(['verify', 'setup', 'enable', 'disable', 'recovery-codes'])

export async function POST(request: Request, context: { params: Promise<{ action: string }> }) {
  const rejected = checkBrowserMutation(request)
  if (rejected) return rejected
  const { action } = await context.params
  if (!ACTIONS.has(action)) return apiErrorResponse(404, 'NOT_FOUND', 'Unknown MFA action')
  let body: unknown
  try { body = await readBoundedJson(request, 4096) } catch { return apiErrorResponse(400, 'VALIDATION_ERROR', 'Invalid MFA request') }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return apiErrorResponse(400, 'VALIDATION_ERROR', 'Invalid MFA request')
  const headers = { 'content-type': 'application/json', 'x-request-id': request.headers.get('x-request-id') ?? '' }
  if (action === 'verify') {
    if (!('challengeToken' in body) || !('code' in body)
      || typeof body.challengeToken !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(body.challengeToken)
      || typeof body.code !== 'string' || body.code.length < 6 || body.code.length > 64) {
      return apiErrorResponse(400, 'VALIDATION_ERROR', 'Invalid verification format')
    }
    const upstream = await proxyBackend('/auth/mfa/verify', {
      method: 'POST', signal: request.signal, headers,
      body: JSON.stringify({ challengeToken: body.challengeToken, code: body.code }),
    })
    upstream.headers.set('Cache-Control', 'private, no-store')
    if (!upstream.ok) return upstream
    let result: unknown
    try { result = await upstream.json() } catch { return apiErrorResponse(502, 'BACKEND_UNAVAILABLE', 'Invalid login response', upstream.headers.get('x-request-id')) }
    return completeLoginResponse(result, upstream)
  }
  const response = await proxySessionBackend(`/auth/mfa/${action}`, {
    method: 'POST', signal: request.signal, headers, body: JSON.stringify(body),
  })
  response.headers.set('Cache-Control', 'private, no-store')
  return response
}
