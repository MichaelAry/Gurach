export const FORGOTTEN_AFTER = 7 * 24 * 60 * 60 * 1000
export const REACTION_DELAY = 400
export const REACTION_INTERVAL = 4500
export const VISIT_INTERVAL = 90_000
export const VISIT_LIFETIME = 20_000
export const PAUSE_BEFORE_SLEEP = 60_000
const REACTION_DURATION = 3200
const MEMORY_LIMIT = 24
const trackId = /^[a-f\d]{24}$/

export type Corner = 'left' | 'right'
export type Mode = 'home' | 'walk' | 'hidden'
export type Place = 'home' | 'catalogue' | 'track' | 'favorites'
export type SearchKind = 'oldest' | 'familiar'
type Trace = { id: string; playedAt: number; savedAt: number; repeats: number; corner?: Corner }
type Sign = { kind: 'artist' | 'skip'; value: string; until: number }
export type Memory = {
  version: 2; enabled: boolean; walks: boolean; tracks: Trace[]; artists: string[]
  stored: string | null; labels: string[]; signs: Sign[]
}
type Cue = { pose: 'exploring' | 'nesting'; id: string; start: number; end: number }
export type VisitSignal = { place: 'catalogue' | 'favorites'; at: number; until: number }
export type Habitat = {
  memory: Memory; cue?: Cue; visit?: VisitSignal; thread?: { id: string; corner: Corner; at: number }
  latestSave?: { id: string; at: number }; recentEvents?: string[]
}
export type ParasiteEvent =
  | { type: 'listen'; id: string; artist?: string | null; playbackId?: string }
  | { type: 'save'; id: string }

export function memoryKey(listener: string | null) {
  return `gurach:interface-parasite:v1:${listener ?? 'guest'}`
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && trackId.test(value)
}

export function readMemory(raw: string | null): Memory {
  const empty: Memory = { version: 2, enabled: true, walks: false, tracks: [], artists: [], stored: null, labels: [], signs: [] }
  if (!raw || raw.length > 32_000) return empty
  try {
    const value = JSON.parse(raw) as Memory | null
    if (!value || typeof value.enabled !== 'boolean') return empty
    return {
      ...empty,
      enabled: value.enabled,
      walks: value.version === 2 && value.walks === true,
      tracks: Array.isArray(value.tracks) ? value.tracks.filter(row => row && validId(row.id)
        && [row.playedAt, row.savedAt, row.repeats].every(n => Number.isSafeInteger(n) && n >= 0)).slice(0, MEMORY_LIMIT)
        .map(({ id, playedAt, savedAt, repeats, corner }) => ({
          id, playedAt, savedAt, repeats: Math.min(5, repeats),
          ...(corner === 'left' || corner === 'right' ? { corner } : {}),
        })) : [],
      artists: Array.isArray(value.artists) ? value.artists.filter(name => typeof name === 'string' && name.length <= 120).slice(0, MEMORY_LIMIT) : [],
      stored: validId(value.stored) ? value.stored : null,
      labels: Array.isArray(value.labels) ? [...new Set(value.labels.filter(validId))].slice(0, 3) : [],
      signs: Array.isArray(value.signs) ? value.signs.filter(sign => sign && Number.isSafeInteger(sign.until)
        && (sign.kind === 'skip' ? validId(sign.value) : sign.kind === 'artist' && typeof sign.value === 'string' && sign.value.length <= 120))
        .slice(0, 5).map(({ kind, value, until }) => ({ kind, value, until })) : [],
    }
  } catch { return empty }
}

export function modeOf(memory: Memory): Mode {
  return !memory.enabled ? 'hidden' : memory.walks ? 'walk' : 'home'
}

export function placeFor(pathname: string): Place | null {
  if (pathname === '/player') return 'home'
  if (pathname === '/tracks') return 'catalogue'
  if (pathname === '/favorites') return 'favorites'
  if (/^\/tracks\/[a-f\d]{24}$/i.test(pathname)) return 'track'
  return null
}

export function canVisit(signal: VisitSignal, place: Place | null, last: number | undefined, now: number) {
  return place === signal.place && signal.until > now && (last === undefined || now - last >= VISIT_INTERVAL)
}

export function normalizeArtist(artist?: string | null) {
  return artist?.trim().toLowerCase().slice(0, 120) || ''
}

export function receiveEvent(state: Habitat, event: ParasiteEvent, now: number): Habitat {
  if (!state.memory.enabled || !validId(event.id)) return state
  const playback = event.type === 'listen' ? event.playbackId : undefined
  if (playback && state.recentEvents?.includes(playback)) return state
  const { tracks, artists } = state.memory
  const previous = tracks.find(row => row.id === event.id)
  const listened = event.type === 'listen'
  const repeated = listened && Boolean(previous?.playedAt)
  const artist = listened ? normalizeArtist(event.artist) : ''
  const firstArtist = artist && !artists.includes(artist)
  const newPose: Cue['pose'] | undefined = repeated ? 'nesting' : firstArtist ? 'exploring' : undefined
  const cue = newPose && (!state.cue || now - state.cue.start + REACTION_DELAY >= REACTION_INTERVAL)
    ? { pose: newPose, id: event.id, start: now + REACTION_DELAY, end: now + REACTION_DELAY + REACTION_DURATION }
    : state.cue
  const visitPlace = !listened ? 'favorites' : firstArtist ? 'catalogue' : null
  return {
    ...state, cue,
    visit: visitPlace && state.memory.walks ? { place: visitPlace, at: now, until: now + 60_000 } : state.visit,
    latestSave: listened ? state.latestSave : { id: event.id, at: now },
    thread: repeated ? { id: event.id, corner: previous?.corner ?? ((previous?.repeats ?? 0) % 2 === 0 ? 'left' : 'right'), at: now } : state.thread,
    recentEvents: playback ? [playback, ...(state.recentEvents ?? [])].slice(0, MEMORY_LIMIT) : state.recentEvents,
    memory: {
      ...state.memory,
      artists: artist ? [artist, ...artists.filter(name => name !== artist)].slice(0, MEMORY_LIMIT) : artists,
      tracks: [{
        id: event.id,
        playedAt: listened ? now : previous?.playedAt ?? 0,
        savedAt: listened ? previous?.savedAt ?? 0 : now,
        repeats: Math.min(5, (previous?.repeats ?? 0) + Number(repeated)),
        corner: previous?.corner ?? (repeated ? ((previous?.repeats ?? 0) % 2 === 0 ? 'left' : 'right') : undefined),
      }, ...tracks.filter(row => row.id !== event.id)].slice(0, MEMORY_LIMIT),
    },
  }
}

export function weaveThread(state: Habitat, id: string, corner: Corner) {
  if (state.thread?.id !== id || !state.memory.enabled) return state
  return { ...state, thread: undefined, memory: { ...state.memory, tracks: state.memory.tracks.map(row => row.id === id ? { ...row, corner } : row) } }
}

export function nestLevel(memory: Memory | undefined, currentId?: string) {
  if (!memory?.enabled) return 0
  const repeats = memory.tracks.find(row => row.id === currentId)?.repeats ?? 0
  return repeats >= 5 ? 3 : repeats >= 3 ? 2 : repeats >= 1 ? 1 : 0
}

export function lastRemembered(row: Trace, favorites: ReadonlySet<string>) {
  return Math.max(row.playedAt, favorites.has(row.id) ? row.savedAt : 0)
}

export function forgottenIds(memory: Memory, favorites: ReadonlySet<string>, now: number, currentId?: string) {
  if (!memory.enabled) return []
  const skipped = new Set(memory.signs.filter(sign => sign.kind === 'skip' && sign.until > now).map(sign => sign.value))
  return memory.tracks
    .filter(row => row.id !== currentId && !skipped.has(row.id))
    .map(row => ({ id: row.id, lastSeen: lastRemembered(row, favorites) }))
    .filter(row => row.lastSeen > 0 && now - row.lastSeen >= FORGOTTEN_AFTER)
    .sort((left, right) => left.lastSeen - right.lastSeen)
    .map(row => row.id)
}

export function familiarTrack<T extends { artist?: string | null }>(tracks: T[], memory: Memory, now: number) {
  const preferred = new Set(memory.signs.filter(sign => sign.kind === 'artist' && sign.until > now).map(sign => sign.value))
  return tracks.find(track => preferred.has(normalizeArtist(track.artist)))
    ?? tracks.find(track => memory.artists.includes(normalizeArtist(track.artist)))
}

export function giveSign(memory: Memory, kind: Sign['kind'], value: string, now: number) {
  if (!value) return memory
  return { ...memory, signs: [{ kind, value, until: now + FORGOTTEN_AFTER },
    ...memory.signs.filter(sign => sign.until > now && (sign.kind !== kind || sign.value !== value))].slice(0, 5) }
}

export function restingPose(cue: Cue | undefined, now: number, sleeping: boolean, currentId?: string): 'sleeping' | 'idle' | Cue['pose'] {
  if (sleeping) return 'sleeping'
  if (cue && cue.id === currentId && now >= cue.start && now < cue.end) return cue.pose
  return 'idle'
}
