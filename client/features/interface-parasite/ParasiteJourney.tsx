'use client'

import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { useViewer } from '@/features/auth/ViewerProvider'
import { useFavorites } from '@/features/favorites/FavoritesProvider'
import { usePlayerTransport } from '@/features/player/PlayerProvider'
import { useQueue } from '@/features/queue/hooks'
import { resolveTracks } from '@/features/queue/api/resolveTracks'
import type { TrackListItem } from '@/features/tracks/types'
import { useParasite } from './ParasiteProvider'
import {
  canVisit, familiarTrack, forgottenIds, giveSign, lastRemembered, modeOf, normalizeArtist,
  PAUSE_BEFORE_SLEEP, placeFor, readMemory, restingPose, VISIT_INTERVAL, VISIT_LIFETIME, weaveThread,
  type Corner, type Habitat, type SearchKind,
} from './parasite'

type Item = { track: TrackListItem; kind: 'found' | 'label'; date?: number; savedOnly?: boolean }
type SearchAction = { type: 'search'; kind: SearchKind } | { type: 'label'; id: string } | { type: 'open'; id: string; stored: boolean }
type Result = { route: string; status: 'empty' | 'missing' }
  | { route: string; status: 'loading'; item: Item | null; request: SearchAction }
  | { route: string; status: 'error'; retry: SearchAction; item: Item | null }
  | { route: string; status: 'ready'; item: Item }
type Pose = ReturnType<typeof restingPose> | 'found' | 'carrying' | 'greeting'

const JourneyContext = createContext<ReturnType<typeof useJourneyState> | null>(null)
export function useParasiteJourney() {
  return useContext(JourneyContext)
}

const EMPTY_HABITAT = { memory: { ...readMemory(null), enabled: false } }

export function ParasiteJourney({ children }: { children: ReactNode }) {
  const { confirmed } = useViewer()
  const { habitat } = useParasite()
  const value = useJourneyState(habitat ?? EMPTY_HABITAT, confirmed)
  return <JourneyContext.Provider value={confirmed && habitat?.memory.enabled ? value : null}>{children}</JourneyContext.Provider>
}

function automaticVisitBlocked() {
  const active = document.activeElement
  if (document.hidden || active?.closest('.parasite-shelf, textarea, input, select, [contenteditable="true"], [role="slider"]')) return true
  return [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')]
    .some(dialog => dialog.getClientRects().length > 0 && getComputedStyle(dialog).visibility === 'visible'
      && !dialog.closest('[aria-hidden="true"]'))
}

function useJourneyState(habitat: Habitat, confirmed: boolean) {
  const pathname = usePathname()
  const router = useRouter()
  const place = placeFor(pathname)
  const { user, isConfirmed } = useViewer()
  const listener = user?.id ?? null
  const { ids: favorites } = useFavorites()
  const { current, playing, selectedEntryId } = usePlayerTransport()
  const queue = useQueue()
  const { change, isEnabled } = useParasite()
  const { memory, cue, visit, latestSave } = habitat
  const roaming = modeOf(memory) === 'walk'
  const currentId = current?._id

  const [encounter, setEncounter] = useState<{ route: string; kind: 'invited' | 'automatic' | 'home' } | null>(null)
  const [pocket, setPocket] = useState<{ route: string; open: boolean } | null>(null)
  const [result, setResult] = useState<Result | null>(null)
  const [homeItem, setHomeItem] = useState<Item | null>(null)
  const [now, setNow] = useState(0)
  const [pauseMarker, setPauseMarker] = useState<string | null>(null)
  const pending = useRef<AbortController | null>(null)
  const lastVisit = useRef<number | undefined>(undefined)
  const handledVisit = useRef<typeof visit>(undefined)
  const candidates = useRef({ memory, favorites, currentId })
  useLayoutEffect(() => { candidates.current = { memory, favorites, currentId } }, [memory, favorites, currentId])

  const scopedEncounter = encounter?.route === pathname ? encounter : null
  const scopedResult = result?.route === pathname ? result : null
  const hand = scopedResult && 'item' in scopedResult ? scopedResult.item : !scopedResult && place === 'home' ? homeItem : null
  const item = hand && (!hand.savedOnly || favorites.has(hand.track._id)) ? hand : null
  const open = pocket?.route === pathname && pocket.open
  const visible = place === 'home' || Boolean(roaming && place
    && (scopedEncounter?.kind === 'invited' || scopedEncounter?.kind === 'automatic'))
  const thread = currentId && habitat.thread?.id === currentId ? habitat.thread : undefined
  const latestLabel = place === 'favorites' && latestSave && favorites.has(latestSave.id) ? latestSave.id : null
  const sleeping = (queue.status === 'ready' && queue.canonical.entries.length === 0 && !current)
    || (!playing && selectedEntryId != null && pauseMarker === selectedEntryId)
  const pose: Pose = place === 'home' && sleeping && !open ? 'sleeping'
    : item ? (item.kind === 'found' ? 'found' : 'carrying')
    : latestLabel ? 'carrying'
      : open ? (sleeping ? 'sleeping' : 'greeting')
      : place === 'home' ? restingPose(cue, now, sleeping, currentId) : 'exploring'

  useEffect(() => {
    if (!cue) return
    const time = Date.now()
    const show = window.setTimeout(() => setNow(Date.now()), Math.max(0, cue.start - time))
    const hide = window.setTimeout(() => setNow(Date.now()), Math.max(0, cue.end - time))
    return () => { window.clearTimeout(show); window.clearTimeout(hide) }
  }, [cue])

  useEffect(() => {
    const reset = window.setTimeout(() => setPauseMarker(null), 0)
    if (!memory.enabled || !selectedEntryId || playing || !currentId) return () => window.clearTimeout(reset)
    const deadline = Date.now() + PAUSE_BEFORE_SLEEP
    let timer: number | undefined
    function schedule() {
      window.clearTimeout(timer)
      if (!document.hidden) timer = window.setTimeout(() => setPauseMarker(selectedEntryId), Math.max(0, deadline - Date.now()))
    }
    schedule()
    document.addEventListener('visibilitychange', schedule)
    return () => {
      window.clearTimeout(reset)
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', schedule)
    }
  }, [selectedEntryId, playing, currentId, memory.enabled])

  useEffect(() => {
    if (!confirmed || !roaming || !visit || visit === handledVisit.current || place !== visit.place || open || scopedEncounter) return
    let timer: number | undefined
    function schedule() {
      window.clearTimeout(timer)
      const start = Math.max(visit!.at + 400, lastVisit.current === undefined ? 0 : lastVisit.current + VISIT_INTERVAL)
      const time = Date.now()
      if (Math.max(start, time) >= visit!.until) return
      timer = window.setTimeout(() => {
        const time = Date.now()
        if (visit === handledVisit.current || !canVisit(visit!, place, lastVisit.current, time) || automaticVisitBlocked()) return
        handledVisit.current = visit
        lastVisit.current = time
        setEncounter({ route: pathname, kind: 'automatic' })
      }, Math.max(0, start - time))
    }
    schedule()
    const events = ['visibilitychange', 'focusin', 'focusout', 'pointerup', 'keyup', 'transitionend']
    for (const event of events) document.addEventListener(event, schedule)
    return () => {
      window.clearTimeout(timer)
      for (const event of events) document.removeEventListener(event, schedule)
    }
  }, [confirmed, roaming, visit, place, pathname, open, scopedEncounter])

  useEffect(() => {
    if (scopedEncounter?.kind !== 'automatic' || open) return
    const deadline = Date.now() + VISIT_LIFETIME
    let timer: number | undefined
    function schedule() {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        if (document.activeElement?.closest('.parasite-shelf')) return
        setEncounter(previous => previous === scopedEncounter ? null : previous)
      }, Math.max(0, deadline - Date.now()))
    }
    schedule()
    document.addEventListener('focusout', schedule)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('focusout', schedule)
    }
  }, [scopedEncounter, open])

  useEffect(() => () => {
    pending.current?.abort()
    pending.current = null
  }, [pathname])

  useEffect(() => {
    if (confirmed) return
    pending.current?.abort()
    pending.current = null
    // A routine confirmation of the same session must leave completed encounters intact.
    queueMicrotask(() => setResult(previous => previous?.status === 'loading'
      ? previous.item ? { route: previous.route, status: 'ready', item: previous.item } : null
      : previous))
  }, [confirmed])

  useEffect(() => {
    if (memory.enabled) return
    const timer = window.setTimeout(() => {
      pending.current?.abort()
      pending.current = null
      setEncounter(null)
      setPocket(null)
      setResult(null)
      setHomeItem(null)
    }, 0)
    return () => window.clearTimeout(timer)
  }, [memory.enabled])

  // Keep a result only on the actual destination. Browser Back must not replay an old visit.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setEncounter(previous => previous?.route === pathname ? previous : null)
      setPocket(previous => previous?.route === pathname ? previous : null)
      setResult(previous => previous?.route === pathname ? previous : null)
    }, 0)
    return () => window.clearTimeout(timer)
  }, [pathname])

  function invite() {
    if (!roaming || !place) return
    if (visit) handledVisit.current = visit
    setEncounter({ route: pathname, kind: 'invited' })
  }

  function sendHome() {
    pending.current?.abort()
    pending.current = null
    if (item) setHomeItem(item)
    setResult(null)
    sendHomeAfterStoring()
  }

  async function lookup(ids: string[], select: (tracks: TrackListItem[]) => TrackListItem | undefined,
    onFound: (track: TrackListItem) => void, onEmpty: () => void, retry: SearchAction) {
    if (pending.current || !isConfirmed(listener) || !isEnabled()) return
    if (!ids.length) { onEmpty(); return }
    const controller = new AbortController()
    pending.current = controller
    const active = () => !controller.signal.aborted && isConfirmed(listener) && isEnabled() && window.location.pathname === pathname
    const retained = retry.type === 'open' ? item : null
    setResult({ route: pathname, status: 'loading', item: retained, request: retry })
    try {
      const { items } = await resolveTracks(ids, AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]))
      if (!active()) return
      const playable = new Map(items.flatMap(row => row.availability === 'playable' && row.track?.audio ? [[row.trackId, row.track] as const] : []))
      const track = select(ids.flatMap(id => { const found = playable.get(id); return found ? [found] : [] }))
      if (track) onFound(track)
      else onEmpty()
    } catch {
      if (active()) setResult({ route: pathname, status: 'error', retry, item: retained })
    } finally {
      if (pending.current === controller) pending.current = null
    }
  }

  function search(kind: SearchKind) {
    const ids = forgottenIds(memory, favorites, Date.now(), currentId)
    void lookup(ids, tracks => {
      const current = candidates.current
      const time = Date.now()
      const resolved = new Map(tracks.map(track => [track._id, track]))
      const remaining = forgottenIds(current.memory, current.favorites, time, current.currentId).flatMap(id => {
        const track = resolved.get(id)
        return track ? [track] : []
      })
      return kind === 'oldest' ? remaining[0] : familiarTrack(remaining, current.memory, time)
    }, track => {
      const current = candidates.current
      const row = current.memory.tracks.find(trace => trace.id === track._id)
      setResult({ route: pathname, status: 'ready', item: {
        track, kind: 'found', date: row ? lastRemembered(row, current.favorites) : undefined, savedOnly: !row?.playedAt,
      } })
    }, () => setResult({ route: pathname, status: 'empty' }), { type: 'search', kind })
  }

  function showLabel(id: string) {
    void lookup([id], tracks => tracks[0], track => setResult({ route: pathname, status: 'ready', item: { track, kind: 'label' } }),
      () => {
        change(previous => ({ ...previous, memory: { ...previous.memory, labels: previous.memory.labels.filter(label => label !== id) } }))
        setResult({ route: pathname, status: 'missing' })
      }, { type: 'label', id })
  }

  function openTrack(trackId: string, stored = false) {
    const previous = item
    void lookup([trackId], tracks => tracks[0], track => {
      const href = `/tracks/${track._id}`
      const carry = roaming && (stored || previous?.kind === 'found')
      if (carry) {
        const row = memory.tracks.find(trace => trace.id === track._id)
        setResult({ route: href, status: 'ready', item: previous?.kind === 'found' && previous.track._id === trackId
          ? { ...previous, track, savedOnly: !stored && previous.savedOnly }
          : { track, kind: 'found', date: row ? lastRemembered(row, favorites) : undefined } })
        setEncounter({ route: href, kind: 'invited' })
        setPocket({ route: href, open: true })
      } else setResult(null)
      if (href !== pathname) router.push(href)
    }, () => {
      change(previous => ({ ...previous, memory: { ...previous.memory,
        stored: previous.memory.stored === trackId ? null : previous.memory.stored,
        labels: previous.memory.labels.filter(label => label !== trackId),
      } }))
      setResult({ route: pathname, status: 'missing' })
    }, { type: 'open', id: trackId, stored })
  }

  function storeFound() {
    if (item?.kind !== 'found') return
    change(previous => ({ ...previous, memory: { ...previous.memory, stored: item.track._id } }))
    setHomeItem(null)
    setResult(null)
    if (place !== 'home') sendHomeAfterStoring()
  }

  function sendHomeAfterStoring() {
    if (visit) handledVisit.current = visit
    setEncounter({ route: pathname, kind: 'home' })
    setPocket(null)
  }

  function sign(kind: 'artist' | 'skip') {
    if (item?.kind !== 'found') return
    const value = kind === 'artist' ? normalizeArtist(item.track.artist) : item.track._id
    change(previous => ({ ...previous, memory: giveSign(previous.memory, kind, value, Date.now()) }))
    setHomeItem(null)
    setResult(null)
    setPocket(null)
  }

  function fold() {
    if (item?.kind !== 'label') return
    change(previous => ({ ...previous, latestSave: previous.latestSave?.id === item.track._id ? undefined : previous.latestSave,
      memory: { ...previous.memory, labels: [item.track._id,
      ...previous.memory.labels.filter(id => id !== item.track._id)].slice(0, 3) } }))
    setResult(null)
    setHomeItem(null)
  }

  function retry() {
    if (scopedResult?.status !== 'error') return
    const action = scopedResult.retry
    if (action.type === 'search') search(action.kind)
    else if (action.type === 'label') showLabel(action.id)
    else openTrack(action.id, action.stored)
  }

  function close() {
    pending.current?.abort()
    pending.current = null
    if (scopedResult?.status === 'loading') {
      setResult(item ? { route: pathname, status: 'ready', item } : null)
    }
    setPocket({ route: pathname, open: false })
  }

  function removeLabel(id: string) {
    if ((scopedResult?.status === 'loading' && scopedResult.request.type !== 'search' && scopedResult.request.id === id)
      || (scopedResult?.status === 'error' && scopedResult.retry.type !== 'search' && scopedResult.retry.id === id)
      || (item?.kind === 'label' && item.track._id === id)) {
      pending.current?.abort()
      pending.current = null
      setResult(null)
    }
    if (homeItem?.kind === 'label' && homeItem.track._id === id) setHomeItem(null)
    change(previous => ({ ...previous, memory: {
      ...previous.memory, labels: previous.memory.labels.filter(label => label !== id),
    } }))
  }

  return {
    place, visible, roaming, open, pose, thread, item, result: scopedResult, memory, invite, sendHome, search, openTrack,
    storeFound, sign, fold, showLabel, close, retry,
    latestLabel,
    greet: () => { if (open) close(); else setPocket({ route: pathname, open: true }) },
    returnItem: () => { setResult(null); setHomeItem(null) },
    weave: (corner: Corner) => { if (thread) change(previous => weaveThread(previous, thread.id, corner)) },
    removeLabel,
    clear: () => {
      close()
      setResult(null)
      setHomeItem(null)
      change(previous => ({ memory: { ...readMemory(null), enabled: previous.memory.enabled, walks: previous.memory.walks } }))
    },
  }
}
