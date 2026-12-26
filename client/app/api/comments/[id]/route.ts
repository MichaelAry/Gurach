import { checkBrowserMutation } from '@/lib/server/csrf'
import { proxySessionBackend } from '@/lib/server/session'
import { connection, type NextRequest } from 'next/server'
import { confirmationHeader } from '@/lib/server/confirmation'

interface RouteContext {
  params: Promise<{ id: string }>
}

export async function DELETE(request: NextRequest, { params }: RouteContext) {
  const rejected = checkBrowserMutation(request)
  if (rejected) { rejected.headers.set('Cache-Control', 'private, no-store'); return rejected }
  await connection()
  const { id } = await params
  return proxySessionBackend(`/comments/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    signal: request.signal,
    headers: { ...confirmationHeader(request), 'x-request-id': request.headers.get('x-request-id') ?? '' },
  })
}
