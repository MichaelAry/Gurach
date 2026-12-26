import { privateApiErrorResponse } from '@/lib/server/api-error-response'
import { readBoundedJson } from '@/lib/server/bounded-json'
import { checkBrowserMutation } from '@/lib/server/csrf'
import { proxySessionBackend } from '@/lib/server/session'

type Context = { params: Promise<{ viewerId: string; id: string }> }

async function forward(request: Request, { params }: Context, method: 'GET' | 'PUT') {
  const { viewerId, id } = await params
  const isId = (value: string) => /^[a-f\d]{24}$/i.test(value)
  if (!isId(viewerId) || !isId(id)) return privateApiErrorResponse(400, 'VALIDATION_ERROR', 'Invalid account or track id')
  let body: string | undefined
  if (method === 'PUT') {
    try {
      body = JSON.stringify(await readBoundedJson(request, 8192))
    } catch {
      return privateApiErrorResponse(400, 'VALIDATION_ERROR', 'Invalid archive case')
    }
  }
  const response = await proxySessionBackend(`/account/music-findings/${viewerId}/${id}`, {
    method, signal: request.signal, body,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
  })
  response.headers.set('Cache-Control', 'private, no-store')
  return response
}

export function GET(request: Request, context: Context) {
  return forward(request, context, 'GET')
}

export function PUT(request: Request, context: Context) {
  return checkBrowserMutation(request) ?? forward(request, context, 'PUT')
}
