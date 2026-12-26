import { describe, expect, it } from 'vitest'
import { boundaryLoginDelayMs } from './request-guard'
import {
  MAX_RETRY_AFTER_MS, parseRetryAfterMs, retryDecision, retryDelayMs,
} from './rate-limit-core'

describe('Retry-After parsing and bounded retry policy', () => {
  it('honors integer-second and HTTP-date Retry-After values with a small safety margin', () => {
    expect(parseRetryAfterMs('7')).toBe(7_000)
    expect(retryDelayMs('7')).toBe(7_250)
    const now = Date.UTC(2026, 11, 26, 12, 0, 0)
    expect(parseRetryAfterMs(new Date(now + 4_000).toUTCString(), now)).toBe(4_000)
    expect(retryDelayMs('1', now)).toBe(1_250)
  })

  it.each([undefined, null, '', '  ', '0', '-1', 'soon', '999', '1.5'])('refuses an invalid or excessive Retry-After %j', (value) => {
    expect(() => parseRetryAfterMs(value as string | undefined)).toThrow()
  })

  it('rejects a date beyond the bounded wait instead of sleeping indefinitely', () => {
    const now = Date.UTC(2026, 11, 26, 12, 0, 0)
    expect(() => parseRetryAfterMs(new Date(now + MAX_RETRY_AFTER_MS + 5_000).toUTCString(), now)).toThrow(/bounded/)
  })

  it('retries only safe methods and honors the server delay', () => {
    expect(retryDecision({ status: 429, method: 'GET', retryAfter: '42', attempt: 0 })).toEqual({ action: 'retry', delayMs: 42_250 })
    expect(retryDecision({ status: 429, method: 'HEAD', retryAfter: '2', attempt: 1 })).toEqual({ action: 'retry', delayMs: 2_250 })
    expect(retryDecision({ status: 200, method: 'GET', retryAfter: '42', attempt: 0 })).toEqual({ action: 'return' })
  })

  it('never replays state-changing requests or retries beyond the limit', () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const result = retryDecision({ status: 429, method, retryAfter: '2', attempt: 0 })
      expect(result.action).toBe('fail')
      expect(result.action === 'fail' && result.reason).toMatch(/not retried automatically/)
    }
    expect(retryDecision({ status: 429, method: 'GET', retryAfter: '2', attempt: 2 }).action).toBe('fail')
    expect(retryDecision({ status: 429, method: 'GET', attempt: 0 }).action).toBe('fail')
  })

  it('allows only a proven side-effect-free login boundary rejection to wait and retry', () => {
    expect(boundaryLoginDelayMs({ retryAfter: '5', errorCode: 'RATE_LIMITED', sessionCookiePresent: false, attempt: 0 })).toBe(5_250)
    expect(() => boundaryLoginDelayMs({ retryAfter: '5', errorCode: 'INTERNAL_ERROR', sessionCookiePresent: false, attempt: 0 })).toThrow(/RATE_LIMITED/)
    expect(() => boundaryLoginDelayMs({ retryAfter: '5', errorCode: 'RATE_LIMITED', sessionCookiePresent: true, attempt: 0 })).toThrow(/session cookie/)
    expect(() => boundaryLoginDelayMs({ retryAfter: '5', errorCode: 'RATE_LIMITED', sessionCookiePresent: false, attempt: 2 })).toThrow(/bounded/)
  })
})
