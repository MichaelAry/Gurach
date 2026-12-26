import 'server-only'
import { checkBrowserMutation } from './csrf'
import { readBoundedJson } from './bounded-json'
import { privateApiErrorResponse } from './api-error-response'
import { proxySessionBackend } from './session'
import { invalidateTrackCaches } from './track-cache'
import { confirmationTokenPattern } from './confirmation'

export async function moderateTrack(request: Request, id: string, action: 'reports' | 'unpublish') {
  const rejected = checkBrowserMutation(request)
  if (rejected) { rejected.headers.set('Cache-Control', 'private, no-store'); return rejected }
  if (!/^[a-f\d]{24}$/i.test(id)) return privateApiErrorResponse(400, 'VALIDATION_ERROR', 'Invalid track')
  let body: unknown
  try { body = await readBoundedJson(request, 16384) } catch { return privateApiErrorResponse(400, 'VALIDATION_ERROR', 'Invalid report') }
  if (!body || typeof body !== 'object' || !('reason' in body) || typeof body.reason !== 'string' || !body.reason.trim() || body.reason.length > 2000) return privateApiErrorResponse(400, 'VALIDATION_ERROR', 'Invalid reason')
  const supplied = 'confirmationToken' in body && typeof body.confirmationToken === 'string' ? body.confirmationToken : request.headers.get('x-gurach-confirm')
  if (supplied && !confirmationTokenPattern.test(supplied)) return privateApiErrorResponse(400, 'VALIDATION_ERROR', 'Invalid confirmation token')
  const response = await proxySessionBackend(`/tracks/${id}/${action}`, {
    method: 'POST', signal: request.signal,
    headers: { 'content-type': 'application/json', ...(supplied ? { 'x-gurach-confirm': supplied } : {}) },
    body: JSON.stringify({ reason: body.reason }),
  })
  if (response.ok && action === 'unpublish') invalidateTrackCaches(id)
  return response
}
