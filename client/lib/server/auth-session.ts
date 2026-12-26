import 'server-only'
import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import { privateApiErrorResponse } from './api-error-response'
import { sessionCookieName, sessionCookieOptions } from './session'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export async function completeLoginResponse(result: unknown, upstream: Response): Promise<Response> {
  if (!isRecord(result) || typeof result.token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(result.token)) {
    return privateApiErrorResponse(502, 'BACKEND_UNAVAILABLE', 'Invalid login response', upstream.headers.get('x-request-id'))
  }
  const expiry = new Date(typeof result.expiresAt === 'string' ? result.expiresAt : '')
  if (!Number.isFinite(expiry.valueOf()) || expiry.valueOf() <= Date.now()) {
    return privateApiErrorResponse(502, 'BACKEND_UNAVAILABLE', 'Invalid login response', upstream.headers.get('x-request-id'))
  }
  const user = result.user
  if (!isRecord(user) || typeof user.id !== 'string' || typeof user.username !== 'string'
    || typeof user.displayName !== 'string' || (user.role !== 'user' && user.role !== 'admin')
    || (user.mfaEnabled !== undefined && typeof user.mfaEnabled !== 'boolean')
    || (user.preferredLocale !== undefined && user.preferredLocale !== 'en' && user.preferredLocale !== 'ru')) {
    return privateApiErrorResponse(502, 'BACKEND_UNAVAILABLE', 'Invalid login response', upstream.headers.get('x-request-id'))
  }
  const expires = new Date(Math.min(expiry.valueOf(), Date.now() + 7 * 86400000))
  ;(await cookies()).set(sessionCookieName(), result.token, { ...sessionCookieOptions(), expires })
  return NextResponse.json({
    user: {
      id: user.id, username: user.username, displayName: user.displayName, role: user.role,
      ...(user.preferredLocale ? { preferredLocale: user.preferredLocale } : {}),
      mfaEnabled: user.mfaEnabled === true,
    },
    expiresAt: expires.toISOString(),
  }, { headers: { 'Cache-Control': 'private, no-store', 'x-request-id': upstream.headers.get('x-request-id') ?? '' } })
}

export function mfaChallengeResponse(result: unknown, upstream: Response): Response | null {
  if (!isRecord(result) || result.mfaRequired !== true) return null
  const expiry = new Date(typeof result.expiresAt === 'string' ? result.expiresAt : '')
  if (typeof result.challengeToken !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(result.challengeToken)
    || !Number.isFinite(expiry.valueOf()) || expiry.valueOf() <= Date.now()) {
    return privateApiErrorResponse(502, 'BACKEND_UNAVAILABLE', 'Invalid login response', upstream.headers.get('x-request-id'))
  }
  return NextResponse.json({
    mfaRequired: true, challengeToken: result.challengeToken, expiresAt: expiry.toISOString(),
  }, { headers: { 'Cache-Control': 'private, no-store', 'x-request-id': upstream.headers.get('x-request-id') ?? '' } })
}
