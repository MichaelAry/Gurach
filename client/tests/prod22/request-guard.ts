// Runtime helpers for respecting the real PROD-10 rate limits in browser and
// API tests. Safe GET/HEAD/OPTIONS requests may wait the server's Retry-After
// and retry a bounded number of times; state-changing requests are never
// repeated automatically.
import type { APIRequestContext, APIResponse, BrowserContext, Request } from '@playwright/test'
import {
  MAX_RATE_LIMIT_RETRIES,
  RateLimitError,
  retryDecision,
  retryDelayMs,
  sleep,
} from './rate-limit-core'

const guardedRequests = new WeakSet<APIRequestContext>()
const originalFetchByRequest = new WeakMap<APIRequestContext, APIRequestContext['fetch']>()
const routedContexts = new WeakSet<BrowserContext>()

export async function stopBrowserGuard(context: BrowserContext): Promise<void> {
  if (!routedContexts.delete(context)) return
  await context.unrouteAll({ behavior: 'ignoreErrors' })
}

export async function closeGuardedContext(context: BrowserContext): Promise<void> {
  await stopBrowserGuard(context)
  await context.close()
}

function isRequest(value: unknown): value is Request {
  return Boolean(value && typeof value === 'object' && 'url' in value && typeof (value as { method?: unknown }).method === 'string')
}

export function guardApiRequest(request: APIRequestContext): APIRequestContext {
  if (guardedRequests.has(request)) return request
  guardedRequests.add(request)
  const originalFetch = request.fetch.bind(request)
  originalFetchByRequest.set(request, originalFetch)

  const run = async (
    method: string,
    url: string | Request,
    options: Record<string, unknown> = {},
  ): Promise<APIResponse> => {
    let attempt = 0
    for (;;) {
      const response = await originalFetch(url, options as Parameters<APIRequestContext['fetch']>[1])
      const decision = retryDecision({
        status: response.status(),
        method,
        retryAfter: response.headers()['retry-after'],
        attempt,
      })
      if (decision.action === 'return') return response
      if (decision.action === 'fail') {
        throw new RateLimitError(
          `${method} ${String(url)}: HTTP 429: ${decision.reason}`,
          method,
          String(url),
        )
      }
      attempt += 1
      await sleep(decision.delayMs)
    }
  }

  const target = request as unknown as Record<string, unknown>
  target.get = (url: string, options: Record<string, unknown> = {}) => run('GET', url, { ...options, method: 'GET' })
  target.head = (url: string, options: Record<string, unknown> = {}) => run('HEAD', url, { ...options, method: 'HEAD' })
  target.post = (url: string, options: Record<string, unknown> = {}) => run('POST', url, { ...options, method: 'POST' })
  target.put = (url: string, options: Record<string, unknown> = {}) => run('PUT', url, { ...options, method: 'PUT' })
  target.patch = (url: string, options: Record<string, unknown> = {}) => run('PATCH', url, { ...options, method: 'PATCH' })
  target.delete = (url: string, options: Record<string, unknown> = {}) => run('DELETE', url, { ...options, method: 'DELETE' })
  target.fetch = (url: string | Request, options: Record<string, unknown> = {}) => {
    const method = String(options.method ?? (isRequest(url) ? url.method : 'GET')).toUpperCase()
    return run(method, url, options)
  }
  return request
}

export function rawApiFetch(
  request: APIRequestContext,
  url: string,
  options: Parameters<APIRequestContext['fetch']>[1],
): Promise<APIResponse> {
  const original = originalFetchByRequest.get(request)
  if (!original) throw new Error('API request context is not guarded')
  return original(url, options)
}

export async function guardBrowserContext(context: BrowserContext): Promise<void> {
  guardApiRequest(context.request)
  if (routedContexts.has(context)) return
  routedContexts.add(context)
  const origin = new URL(process.env.PROD22_BASE_URL ?? 'https://invalid').origin
  await context.route('**/*', async (route) => {
    const request = route.request()
    const method = request.method().toUpperCase()
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      await route.continue()
      return
    }
    let url: URL
    try {
      url = new URL(request.url())
    } catch {
      await route.continue()
      return
    }
    if (url.origin !== origin) {
      await route.continue()
      return
    }
    const guarded = url.pathname.startsWith('/api/')
      || url.pathname.startsWith('/static/')
      || request.resourceType() === 'document'
    if (!guarded) {
      await route.continue()
      return
    }
    let attempt = 0
    try {
      for (;;) {
        const response = await route.fetch()
        const decision = retryDecision({
          status: response.status(),
          method,
          retryAfter: response.headers()['retry-after'],
          attempt,
        })
        if (decision.action === 'return' || decision.action === 'fail') {
          await route.fulfill({ response })
          return
        }
        attempt += 1
        await sleep(decision.delayMs)
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (/Target page, context or browser has been closed|Test ended|Route is already handled|Cannot find context/i.test(message)) return
      throw error
    }
  })
}

/**
 * A `POST /auth/login` 429 produced by the boundary guard happens before the
 * controller: it carries RATE_LIMITED and no session cookie. Only that proven
 * side-effect-free rejection may be retried after the real Retry-After; every
 * other 429/login response is surfaced instead of replaying a login write.
 */
export function boundaryLoginDelayMs({
  retryAfter,
  errorCode,
  sessionCookiePresent,
  attempt,
}: {
  retryAfter: string | null | undefined
  errorCode: unknown
  sessionCookiePresent: boolean
  attempt: number
}): number {
  if (errorCode !== 'RATE_LIMITED') {
    throw new Error('Login received HTTP 429 without a RATE_LIMITED boundary rejection; refusing retry')
  }
  if (sessionCookiePresent) {
    throw new Error('Login received HTTP 429 with a session cookie; refusing retry to avoid duplicate session writes')
  }
  if (attempt >= MAX_RATE_LIMIT_RETRIES) {
    throw new Error(`Login still rate-limited after ${attempt} bounded Retry-After retries`)
  }
  return retryDelayMs(retryAfter)
}
