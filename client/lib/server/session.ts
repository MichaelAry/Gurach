import 'server-only'
import { cookies } from 'next/headers'
import { connection } from 'next/server'
import { proxyBackend, type BackendRequestInit } from './backend'

export const sessionCookieName = () => process.env.NODE_ENV === 'production' ? '__Host-gurach_session' : 'gurach_session'
export const sessionCookieOptions = () => ({ httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax' as const, path: '/' })
export async function sessionToken(): Promise<string | undefined> {
  const value = (await cookies()).get(sessionCookieName())?.value
  return value && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : undefined
}
export async function proxySessionBackend(path: string, init?: BackendRequestInit): Promise<Response> {
  const response = await proxyBackend(path, init, await sessionToken())
  response.headers.set('Cache-Control', 'private, no-store')
  return response
}
/** Request-scoped lookup; never put this inside a shared cache. */
export async function getViewerSession() {
  // The backend proxy generates a fresh request ID, including for anonymous visitors.
  await connection()
  const response = await proxySessionBackend('/auth/me')
  if (response.status === 401) return null
  if (!response.ok) throw new Error('Session lookup failed')
  return response.json()
}
