import type { Instrumentation } from 'next'
import { REQUEST_ID_HEADER, normalizeWebRoute, resolveRequestId, writeWebLog } from '@/lib/server/observability'

function safeCode(value: string | undefined): string | undefined {
  return value && /^[A-Za-z0-9._:-]{1,128}$/.test(value) ? value : undefined
}

/** Correlates server-side Next errors by request ID without recording messages or headers. */
export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  const supplied = request.headers[REQUEST_ID_HEADER]
  const headerValue = Array.isArray(supplied) ? supplied[0] : supplied
  const requestId = resolveRequestId(headerValue)
  const errorName = error instanceof Error ? error.name : 'UnknownError'
  const digest = error && typeof error === 'object' && 'digest' in error ? safeCode(String(error.digest)) : undefined
  writeWebLog('error', 'web.request.error', {
    requestId,
    method: request.method,
    route: normalizeWebRoute(context.routePath || request.path),
    errorName: safeCode(errorName) ?? 'Error',
    ...(digest ? { digest } : {}),
    routerKind: context.routerKind,
    routeType: context.routeType,
  })
}
