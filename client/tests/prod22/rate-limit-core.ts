export const MAX_RETRY_AFTER_MS = 65_000
export const RETRY_AFTER_MARGIN_MS = 250
export const MAX_RATE_LIMIT_RETRIES = 2

export class RateLimitError extends Error {
  constructor(message: string, readonly method: string, readonly url: string, readonly retryAfterMs?: number) {
    super(message)
    this.name = 'RateLimitError'
  }
}

/**
 * Parses the actual Retry-After header. Never guesses a delay and rejects
 * missing, malformed, non-positive or excessive values instead of retrying.
 */
export function parseRetryAfterMs(value: string | undefined | null, now = Date.now()): number {
  if (typeof value !== 'string' || !value.trim()) throw new Error('HTTP 429 response is missing Retry-After')
  const trimmed = value.trim()
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed)
    if (!Number.isSafeInteger(seconds) || seconds < 1) throw new Error(`Invalid Retry-After: ${trimmed}`)
    const delay = seconds * 1000
    if (delay > MAX_RETRY_AFTER_MS) throw new Error(`Retry-After ${seconds}s exceeds the bounded synthetic-test wait`)
    return delay
  }
  if (/^[+-]?\d/.test(trimmed)) throw new Error(`Invalid Retry-After: ${trimmed}`)
  const date = Date.parse(trimmed)
  if (!Number.isFinite(date)) throw new Error(`Invalid Retry-After date: ${trimmed}`)
  const delay = Math.max(0, date - now)
  if (delay > MAX_RETRY_AFTER_MS) throw new Error(`Retry-After date exceeds the bounded synthetic-test wait`)
  return delay
}

export function retryDelayMs(value: string | undefined | null, now = Date.now()): number {
  return parseRetryAfterMs(value, now) + RETRY_AFTER_MARGIN_MS
}

export type RetryDecision =
  | { action: 'return' }
  | { action: 'retry'; delayMs: number }
  | { action: 'fail'; reason: string }

/**
 * Safe requests (GET/HEAD/OPTIONS) may be repeated after a real Retry-After.
 * State-changing requests are never retried automatically: their 429 is
 * surfaced to the caller so a write can not be issued twice.
 */
export function retryDecision({
  status, method, retryAfter, attempt, now = Date.now(), maxRetries = MAX_RATE_LIMIT_RETRIES,
}: {
  status: number
  method: string
  retryAfter?: string | null
  attempt: number
  now?: number
  maxRetries?: number
}): RetryDecision {
  if (status !== 429) return { action: 'return' }
  const normalized = method.toUpperCase()
  if (!['GET', 'HEAD', 'OPTIONS'].includes(normalized)) {
    return { action: 'fail', reason: `${normalized} 429 is not retried automatically to avoid duplicate write requests` }
  }
  if (attempt >= maxRetries) {
    return { action: 'fail', reason: `${normalized} still received 429 after ${attempt} Retry-After retries` }
  }
  try {
    return { action: 'retry', delayMs: retryDelayMs(retryAfter, now) }
  } catch (error) {
    return { action: 'fail', reason: error instanceof Error ? error.message : 'Invalid Retry-After' }
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
