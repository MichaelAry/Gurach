import 'server-only'
import { proxyBackend } from './backend'
import { privateApiErrorResponse } from './api-error-response'
import { checkBrowserMutation } from './csrf'
import { readBoundedJson } from './bounded-json'
import { sessionToken } from './session'

export async function proxyMetadataLookup(request: Request, endpoint: 'search' | 'details') {
  const rejected = checkBrowserMutation(request)
  if (rejected) { rejected.headers.set('Cache-Control', 'private, no-store'); return rejected }
  const requestId = request.headers.get('x-request-id')
  const token = await sessionToken()
  if (!token) return privateApiErrorResponse(401, 'UNAUTHORIZED', 'Sign in required', requestId)
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return privateApiErrorResponse(415, 'UNSUPPORTED_MEDIA_TYPE', 'Expected application/json', requestId)
  }
  let body: unknown
  try {
    body = await readBoundedJson(request, 4096)
  } catch (error) {
    const oversized = error instanceof RangeError
    return privateApiErrorResponse(oversized ? 413 : 400, oversized ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
      'Invalid metadata lookup body', requestId)
  }
  const response = await proxyBackend(`/metadata/${endpoint}`, {
    method: 'POST', signal: request.signal, body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', 'x-request-id': requestId ?? '' },
    timeoutMs: 10_000,
  }, token)
  response.headers.set('Cache-Control', 'private, no-store')
  return response
}
