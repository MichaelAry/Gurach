const prefix = 'gurach:guest-artwork-wear:'
const identityKey = 'gurach:guest-artwork-wear-identity'
const maxSeen = 64
const eventIdPattern = /^\d{16}:[0-9a-f-]{36}$/
export const guestWearChanged = 'gurach:guest-artwork-wear-changed'

export async function guestWearIdentity(storage: Storage) {
  const existing = storage.getItem(identityKey)
  if (existing) return existing
  const initialize = () => {
    const stored = storage.getItem(identityKey)
    if (stored) return stored
    const identity = crypto.randomUUID()
    storage.setItem(identityKey, identity)
    return identity
  }
  return navigator.locks ? navigator.locks.request(identityKey, initialize) : initialize()
}

interface GuestWear {
  version: 2
  seen: string[]
  count: number
  discardedThrough: string
}

function readGuestWear(storage: Storage, trackId: string): GuestWear {
  const raw = storage.getItem(prefix + trackId)
  if (!raw) return { version: 2, seen: [], count: 0, discardedThrough: '' }
  const data = JSON.parse(raw) as Partial<GuestWear> | null
  if (!data || !Array.isArray(data.seen) || typeof data.count !== 'number' || !Number.isSafeInteger(data.count) || data.count < 0) {
    throw new Error('Invalid artwork wear data')
  }
  if (data.version === undefined) {
    if (data.count > data.seen.length || !data.seen.every(id => typeof id === 'string')) throw new Error('Invalid artwork wear data')
    // Bare UUIDs can only come from the old format. Preserve the count and retire those IDs.
    return { version: 2, seen: [], count: data.count, discardedThrough: '' }
  }
  if (data.version !== 2 || typeof data.discardedThrough !== 'string' ||
      (data.discardedThrough !== '' && !eventIdPattern.test(data.discardedThrough)) || data.seen.length > maxSeen) {
    throw new Error('Invalid artwork wear data')
  }
  const { count, seen, discardedThrough } = data
  if (!seen.every((id, index) => typeof id === 'string' && eventIdPattern.test(id) && id > (seen[index - 1] ?? discardedThrough))) {
    throw new Error('Invalid artwork wear data')
  }
  return { version: 2, count, seen, discardedThrough }
}

export function guestWearCount(storage: Storage, trackId: string) {
  return readGuestWear(storage, trackId).count
}

export function guestWearEventId(playbackId: string, qualifiedAt: number) {
  return `${String(qualifiedAt).padStart(16, '0')}:${playbackId}`
}

export function updateGuestWear(storage: Storage, trackId: string, eventId: string | null) {
  const data = readGuestWear(storage, trackId)
  if (eventId === null) {
    data.count = 0
  } else {
    if (!eventIdPattern.test(eventId) || eventId <= data.discardedThrough || data.seen.includes(eventId)) return false
    data.count = Math.min(data.count + 1, Number.MAX_SAFE_INTEGER)
    data.seen.push(eventId)
    data.seen.sort()
    // The watermark keeps evicted IDs ineligible for replay, including after a reset.
    if (data.seen.length > maxSeen) data.discardedThrough = data.seen.shift()!
  }
  storage.setItem(prefix + trackId, JSON.stringify(data))
  return true
}

export async function saveGuestWear(trackId: string, eventId: string | null, isGuest: () => boolean) {
  const save = () => {
    if (isGuest() && updateGuestWear(window.localStorage, trackId, eventId)) {
      window.dispatchEvent(new Event(guestWearChanged))
    }
  }
  if (navigator.locks) await navigator.locks.request(prefix + trackId, save)
  else save()
}

export function artworkWearLevel(count: number) {
  if (count >= 15) return 3
  if (count >= 5) return 2
  return count > 0 ? 1 : 0
}

export function artworkWearPattern(identity: string, trackId: string) {
  let seed = 2166136261
  for (const character of `${identity}:${trackId}`) {
    seed = Math.imul(seed ^ character.charCodeAt(0), 16777619)
  }
  const unsigned = seed >>> 0
  return {
    '--wear-angle': `${35 + unsigned % 100}deg`,
    '--wear-x': `${44 + (unsigned >>> 8) % 15}%`,
    '--wear-y': `${43 + (unsigned >>> 16) % 15}%`,
    '--wear-fold': `${14 + (unsigned >>> 24) % 24}%`,
  }
}
