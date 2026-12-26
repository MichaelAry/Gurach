import 'server-only'
import { createHash, timingSafeEqual } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'

const ALLOWED_WEB_SECRETS = new Set(['CACHE_EVENT_SECRET', 'BFF_PROXY_SECRET', 'EDGE_PROXY_SECRET'])
const SHARED_SECRET_PATTERN = /^[A-Za-z0-9._~-]{32,256}$/
const MAX_SECRET_BYTES = 4096

function assertPrivateFile(name: string, filePath: string): void {
  if (!filePath.startsWith('/')) throw new Error(`${name} file path must be absolute`)
  let stats
  try {
    stats = lstatSync(filePath)
  } catch {
    throw new Error(`${name} file is unavailable`)
  }
  if (!stats.isFile() || stats.isSymbolicLink()) throw new Error(`${name} must be a regular file, not a symlink`)
  if (typeof process.getuid === 'function' && stats.uid !== process.getuid()) {
    throw new Error(`${name} file must be owned by the service user`)
  }
  if ((stats.mode & 0o077) !== 0) throw new Error(`${name} file must not be accessible to group or other users`)
  if (stats.size === 0 || stats.size > MAX_SECRET_BYTES) throw new Error(`${name} file has an invalid size`)
}

/** Web-role secret loader. Supports NAME/NAME_FILE and NAME_PREVIOUS/NAME_PREVIOUS_FILE. */
export function loadClientSecret(envName: string, environment: NodeJS.ProcessEnv = process.env): string | undefined {
  const base = envName.endsWith('_PREVIOUS') ? envName.slice(0, -'_PREVIOUS'.length) : envName
  if (!ALLOWED_WEB_SECRETS.has(base)) throw new Error(`Secret ${base} is not available to the web role`)
  const direct = environment[envName]?.trim()
  const filePath = environment[`${envName}_FILE`]?.trim()
  if (direct && filePath) throw new Error(`${envName} and ${envName}_FILE cannot both be set`)
  if (!direct && !filePath) return undefined
  if (filePath) {
    assertPrivateFile(envName, filePath)
    const value = readFileSync(filePath, 'utf8').trim()
    if (!value) throw new Error(`${envName} file is empty`)
    return value
  }
  return direct
}

export function loadClientSecretRing(envName: string, environment: NodeJS.ProcessEnv = process.env): string[] {
  const current = loadClientSecret(envName, environment)
  const previous = loadClientSecret(`${envName}_PREVIOUS`, environment)
  if (previous && !current) throw new Error(`${envName}_PREVIOUS requires a current ${envName}`)
  const values = [current, previous].filter((value): value is string => Boolean(value))
  for (const value of values) {
    if (!SHARED_SECRET_PATTERN.test(value)) throw new Error(`${envName} must contain 32–256 URL-safe random characters`)
  }
  return values
}

export function matchesClientSecret(candidates: readonly string[], supplied: string | null): boolean {
  if (!supplied) return false
  const suppliedDigest = createHash('sha256').update(supplied, 'utf8').digest()
  let matched = false
  for (const candidate of candidates) {
    const candidateDigest = createHash('sha256').update(candidate, 'utf8').digest()
    if (timingSafeEqual(candidateDigest, suppliedDigest)) matched = true
  }
  return matched
}
