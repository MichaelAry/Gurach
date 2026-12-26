import 'server-only'

import { createHmac } from 'node:crypto'
import { isIP } from 'node:net'
import { headers as requestHeaders } from 'next/headers'
import { apiUrl } from '@/config/env'
import type { ApiErrorEnvelope } from '@/lib/api/error'
import { readApiError } from '@/lib/api/error'
import { loadClientSecretRing, matchesClientSecret } from './secrets'
import {
  normalizeWebRoute,
  REQUEST_ID_HEADER,
  REQUEST_ID_PATTERN,
  resolveRequestId,
  writeWebLog,
} from './observability'

export interface BackendRequestInit extends RequestInit {
  duplex?: 'half'
  timeoutMs?: number
}

interface BackendProxyInit extends BackendRequestInit {
  forwardClientIp?: boolean
}

async function requestIdFrom(headers: Headers, readRequestContext: boolean): Promise<string> {
  const supplied = headers.get(REQUEST_ID_HEADER)
  if (supplied && REQUEST_ID_PATTERN.test(supplied)) return supplied
  if (readRequestContext) {
    try {
      const current = await requestHeaders()
      const fromContext = current.get(REQUEST_ID_HEADER)
      if (fromContext && REQUEST_ID_PATTERN.test(fromContext)) return fromContext
    } catch { /* Outside a request context, generate a fresh ID. */ }
  }
  return resolveRequestId(undefined)
}

function errorResponse(
  status: 502 | 504,
  code: 'BACKEND_UNAVAILABLE' | 'BACKEND_TIMEOUT',
  requestId: string,
  retryAfter?: string | null,
): Response {
  const body: ApiErrorEnvelope = {
    error: {
      code,
      message: code === 'BACKEND_TIMEOUT' ? 'The backend request timed out' : 'The backend is unavailable',
      requestId,
    },
  }
  return Response.json(body, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'x-request-id': requestId,
      ...(retryAfter ? { 'retry-after': retryAfter } : {}),
    },
  })
}

export class BackendError extends Error {
  constructor(public readonly status: number, public readonly apiError: ApiErrorEnvelope['error'] | null = null) {
    super(apiError
      ? `${apiError.message} [${apiError.code}; request ${apiError.requestId}]`
      : `Backend request failed (${status})`)
    this.name = 'BackendError'
  }
}

export async function backendErrorFrom(response: Response): Promise<BackendError> {
  const payload = await readApiError(response)
  return new BackendError(response.status, payload?.error ?? null)
}

/** Transport only. Feature functions own caching and response contracts. */
export function fetchBackend(
  path: string,
  init: BackendRequestInit = {},
): Promise<Response> {
  const { timeoutMs = 10_000, ...fetchInit } = init
  const timeout = AbortSignal.timeout(timeoutMs)
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout
  return fetch(apiUrl(path), {
    ...fetchInit,
    cache: 'no-store',
    signal,
  })
}

export async function backendHeaders(
  init?: BackendRequestInit,
  sessionToken?: string,
  forwardClientIp = true,
): Promise<Headers> {
  const incomingHeaders = new Headers(init?.headers)
  // Shared cache fills (forwardClientIp: false) must not read request-scoped headers,
  // otherwise Next treats the cached callback as dynamic and re-fetches it per request.
  const requestId = await requestIdFrom(incomingHeaders, forwardClientIp)
  const headers = new Headers()
  for (const name of ['content-type', 'accept']) {
    const value = incomingHeaders.get(name)
    if (value) headers.set(name, value)
  }
  const confirmation = incomingHeaders.get('x-gurach-confirm')
  if (confirmation && /^[A-Za-z0-9_-]{43}$/.test(confirmation)) headers.set('x-gurach-confirm', confirmation)
  headers.set(REQUEST_ID_HEADER, requestId)
  if (forwardClientIp) {
    try {
      const proxySecrets = loadClientSecretRing('BFF_PROXY_SECRET')
      const edgeSecrets = loadClientSecretRing('EDGE_PROXY_SECRET')
      if (proxySecrets.length && edgeSecrets.length) {
        const incoming = await requestHeaders()
        const proof = incoming.get('x-gurach-edge-secret')
        const ip = incoming.get('x-real-ip') ?? ''
        if (matchesClientSecret(edgeSecrets, proof) && isIP(ip)) {
          const identity = `${Date.now()}|${ip}`
          headers.set('x-gurach-boundary', `${identity}|${createHmac('sha256', proxySecrets[0]).update(identity).digest('hex')}`)
        }
      }
    } catch { /* Missing or invalid proof configuration falls back to the API peer limit. */ }
  }
  if (sessionToken && /^[A-Za-z0-9_-]{43}$/.test(sessionToken)) headers.set('authorization', `Bearer ${sessionToken}`)
  return headers
}

/** Preserve actionable API statuses while hiding upstream server errors. */
export async function proxyBackend(
  path: string,
  { forwardClientIp = true, ...init }: BackendProxyInit = {},
  sessionToken?: string,
): Promise<Response> {
  const started = Date.now()
  const headers = await backendHeaders(init, sessionToken, forwardClientIp)
  const requestId = headers.get(REQUEST_ID_HEADER)!
  const method = (init.method ?? 'GET').toUpperCase()
  const route = normalizeWebRoute(path)
  const logResult = (status: number, errorCode?: string, upstreamStatus?: number) => {
    writeWebLog(status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info', 'web.backend.request', {
      requestId,
      method,
      route,
      status,
      durationMs: Date.now() - started,
      ...(errorCode ? { errorCode } : {}),
      ...(upstreamStatus !== undefined ? { upstreamStatus } : {}),
    })
  }
  try {
    const response = await fetchBackend(path, { ...init, headers })
    if (response.status >= 500) {
      const status = 502
      logResult(status, 'BACKEND_UNAVAILABLE', response.status)
      return errorResponse(
        status,
        'BACKEND_UNAVAILABLE',
        response.headers.get('x-request-id') ?? requestId,
        response.headers.get('retry-after'),
      )
    }
    const responseHeaders = new Headers({ 'Cache-Control': 'no-store' })
    for (const name of ['content-type', 'retry-after', 'x-request-id']) {
      const value = response.headers.get(name)
      if (value) responseHeaders.set(name, value)
    }
    if (!responseHeaders.has('x-request-id')) responseHeaders.set('x-request-id', requestId)
    const body = await boundedText(response)
    logResult(response.status)
    return new Response(response.status === 204 ? null : body, {
      status: response.status,
      headers: responseHeaders,
    })
  } catch (error) {
    if (init.signal?.aborted) throw error
    const timedOut = error instanceof Error && error.name === 'TimeoutError'
    const status = timedOut ? 504 : 502
    const code = timedOut ? 'BACKEND_TIMEOUT' : 'BACKEND_UNAVAILABLE'
    logResult(status, code)
    return errorResponse(status, code, requestId)
  }
}

async function boundedText(response: Response): Promise<string> {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > 1024 * 1024) throw new Error('Backend response exceeds limit')
      chunks.push(value)
    }
    return Buffer.concat(chunks).toString('utf8')
  } finally { await reader.cancel().catch(() => undefined) }
}
