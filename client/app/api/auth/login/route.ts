import { readBoundedJson } from '@/lib/server/bounded-json'
import { proxyBackend } from '@/lib/server/backend'
import { checkBrowserMutation } from '@/lib/server/csrf'
import { privateApiErrorResponse } from '@/lib/server/api-error-response'
import { completeLoginResponse, mfaChallengeResponse } from '@/lib/server/auth-session'

export async function POST(request: Request) {
  const rejected = checkBrowserMutation(request)
  if (rejected) return rejected
  let body: unknown
  try { body = await readBoundedJson(request, 4096) } catch { return privateApiErrorResponse(400, 'VALIDATION_ERROR', 'Invalid JSON') }
  if (!body || typeof body !== 'object' || !('username' in body) || !('password' in body) || typeof body.username !== 'string' || typeof body.password !== 'string' || body.username.length > 32 || body.password.length > 512) {
    return privateApiErrorResponse(400, 'VALIDATION_ERROR', 'Invalid credentials format')
  }
  const upstream = await proxyBackend('/auth/login', {
    method: 'POST', signal: request.signal,
    headers: { 'content-type': 'application/json', 'x-request-id': request.headers.get('x-request-id') ?? '' },
    body: JSON.stringify({ username: body.username, password: body.password }),
  })
  upstream.headers.set('Cache-Control', 'private, no-store')
  if (!upstream.ok) return upstream
  let result: unknown
  try { result = await upstream.json() } catch { return privateApiErrorResponse(502, 'BACKEND_UNAVAILABLE', 'Invalid login response', upstream.headers.get('x-request-id')) }
  const challenge = mfaChallengeResponse(result, upstream)
  if (challenge) return challenge
  return completeLoginResponse(result, upstream)
}
