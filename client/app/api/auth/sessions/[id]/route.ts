import { proxySessionBackend } from '@/lib/server/session'
import { checkBrowserMutation } from '@/lib/server/csrf'
import { apiErrorResponse } from '@/lib/server/api-error-response'

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const rejected = checkBrowserMutation(request)
  if (rejected) return rejected
  const { id } = await context.params
  if (!/^[a-f\d]{24}$/i.test(id)) return apiErrorResponse(400, 'VALIDATION_ERROR', 'Invalid session id')
  return proxySessionBackend(`/auth/sessions/${id}`, { method: 'DELETE', signal: request.signal })
}
