import { expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
import { apiErrorResponse, privateApiErrorResponse } from './api-error-response'

it('separates public no-store errors from private session-bound errors', () => {
  const publicError = apiErrorResponse(400, 'VALIDATION_ERROR', 'Invalid query', 'request-1')
  expect(publicError.headers.get('cache-control')).toBe('no-store')
  expect(publicError.headers.get('x-request-id')).toBe('request-1')

  const privateError = privateApiErrorResponse(401, 'UNAUTHORIZED', 'Sign in required', 'request-2')
  expect(privateError.headers.get('cache-control')).toBe('private, no-store')
  expect(privateError.headers.get('x-request-id')).toBe('request-2')
})
