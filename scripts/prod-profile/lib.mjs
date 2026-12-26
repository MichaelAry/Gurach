import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
export const requireServer = createRequire(path.join(root, 'server/package.json'))
export const requireClient = createRequire(path.join(root, 'client/package.json'))
export const { MongoClient, ObjectId } = requireServer('mongodb')

export const DATA_COLLECTIONS = [
  'users', 'sessions', 'recoverytokens', 'tracks', 'comments', 'comment_quarantine',
  'mediaoperations', 'cacheevents', 'metadata_provider_slots', 'playlists',
  'accountfavorites', 'accountlistens', 'queues', 'artworkwearresets',
  'musicfindingentries', 'social_relations', 'friend_request_counters', 'notifications',
  'trackreports', '_gurach_rate_limits', '_gurach_upload_slots',
]

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

export function assertLoopbackHttpUrl(value, label = 'URL') {
  let url
  try { url = new URL(value) } catch { throw new Error(`${label} must be a valid URL`) }
  if (!['http:', 'https:'].includes(url.protocol) || !LOOPBACK_HOSTS.has(url.hostname)
    || url.username || url.password) {
    throw new Error(`${label} must be a plain loopback HTTP(S) address; external hosts are refused`)
  }
  return url
}

export function assertLocalTestMongoUri(uri) {
  let url
  try { url = new URL(uri) } catch { throw new Error('MONGODB_URI must be a valid MongoDB URI') }
  const database = url.pathname.replace(/^\//, '')
  if (url.protocol !== 'mongodb:' || !LOOPBACK_HOSTS.has(url.hostname) || !url.hostname
    || url.host.includes(',') || !/^gurach_test_[A-Za-z0-9_-]+$/.test(database)) {
    throw new Error('Profile scripts require a loopback MongoDB URI with a disposable gurach_test_* database')
  }
  return url
}

export function sanitizeHidden(value) {
  if (Array.isArray(value)) return value.map(sanitizeHidden)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value)
      .filter(([key]) => !['password', 'token', 'tokenHash', 'authorization', 'secret', 'operationId'].includes(key))
      .map(([key, item]) => [key, sanitizeHidden(item)]))
  }
  return value
}

export function id(prefix, index) {
  return new ObjectId(`${prefix.padEnd(8, '0')}${String(index).padStart(16, '0')}`)
}

export function fixedUuid(index) {
  return `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`
}

export function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function normalizeIdentity(value) {
  return String(value ?? '').normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase()
}

export function parseArgs(argv) {
  const options = {}
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index]
    if (!item.startsWith('--')) continue
    const key = item.slice(2)
    const next = argv[index + 1]
    if (next === undefined || next.startsWith('--')) options[key] = true
    else { options[key] = next; index += 1 }
  }
  return options
}

export async function withMongo(uri, work) {
  assertLocalTestMongoUri(uri)
  const client = new MongoClient(uri, { appName: 'gurach-prod-profile', serverSelectionTimeoutMS: 5000 })
  try {
    await client.connect()
    return await work(client.db())
  } finally {
    await client.close()
  }
}

export function percentile(values, fraction) {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))]
}

export function round(value, digits = 2) {
  if (value === null || value === undefined || !Number.isFinite(value)) return value
  const scale = 10 ** digits
  return Math.round(value * scale) / scale
}
