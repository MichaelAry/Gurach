import 'server-only'
import { normalizeHttpBaseUrl } from '@/config/url'
import { loadClientSecretRing } from './secrets'

const HTTP_PROTOCOLS = new Set(['http:', 'https:'])

export interface ClientHealthConfig {
  apiUrl: string
  appOrigin: string
  production: boolean
}

type ConfigResult =
  | { ok: true; config: ClientHealthConfig }
  | { ok: false; reason: string }

function validateOrigin(raw: string | undefined, fallback: string, production: boolean): string | null {
  if (!raw) return production ? null : fallback
  try {
    const parsed = new URL(raw)
    if (!HTTP_PROTOCOLS.has(parsed.protocol) || !parsed.hostname || raw !== parsed.origin) return null
    return parsed.origin
  } catch {
    return null
  }
}

export function resolveClientHealthConfig(environment: NodeJS.ProcessEnv = process.env): ConfigResult {
  const production = environment.NODE_ENV === 'production'
  const rawApiUrl = environment.API_URL?.trim()
  if (!rawApiUrl && production) return { ok: false, reason: 'API_URL is required' }
  let apiUrl: string
  try {
    apiUrl = normalizeHttpBaseUrl('API_URL', rawApiUrl || 'http://localhost:5000')
  } catch {
    return { ok: false, reason: 'API_URL is invalid' }
  }
  const appOrigin = validateOrigin(environment.APP_ORIGIN?.trim(), 'http://localhost:3000', production)
  if (!appOrigin) return { ok: false, reason: 'APP_ORIGIN is missing or not an exact origin' }

  let cacheSecrets: string[]
  let bffSecrets: string[]
  let edgeSecrets: string[]
  try {
    cacheSecrets = loadClientSecretRing('CACHE_EVENT_SECRET', environment)
    bffSecrets = loadClientSecretRing('BFF_PROXY_SECRET', environment)
    edgeSecrets = loadClientSecretRing('EDGE_PROXY_SECRET', environment)
  } catch {
    return { ok: false, reason: 'Secret configuration is invalid' }
  }
  if (production && cacheSecrets.length === 0) {
    return { ok: false, reason: 'CACHE_EVENT_SECRET is required' }
  }
  if (Boolean(bffSecrets.length) !== Boolean(edgeSecrets.length)) {
    return { ok: false, reason: 'BFF_PROXY_SECRET and EDGE_PROXY_SECRET must be configured together' }
  }

  const registration = environment.PUBLIC_REGISTRATION_ENABLED?.trim()
  if (registration !== undefined && registration !== '' && registration !== 'true' && registration !== 'false') {
    return { ok: false, reason: 'PUBLIC_REGISTRATION_ENABLED must be true or false' }
  }

  return {
    ok: true,
    config: { apiUrl, appOrigin, production },
  }
}

export async function checkClientReadiness(
  fetchImpl: typeof fetch = fetch,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  const resolved = resolveClientHealthConfig(environment)
  if (!resolved.ok) return false
  try {
    const response = await fetchImpl(`${resolved.config.apiUrl}/health/ready`, {
      cache: 'no-store',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(1_500),
    })
    if (!response.ok) return false
    const payload: unknown = await response.json()
    return Boolean(payload && typeof payload === 'object' && 'status' in payload && payload.status === 'ok')
  } catch {
    return false
  }
}
