'use client'

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { useViewer } from '@/features/auth/ViewerProvider'
import { memoryKey, readMemory, receiveEvent, type Habitat, type Mode, type ParasiteEvent } from './parasite'

const EventContext = createContext<(event: ParasiteEvent) => void>(() => {})
const HabitatContext = createContext<{
  habitat: Habitat | null
  change: (update: (previous: Habitat) => Habitat) => void
  setMode: (mode: Mode) => void
  isEnabled: () => boolean
}>({ habitat: null, change: () => {}, setMode: () => {}, isEnabled: () => false })
export const useParasiteEvent = () => useContext(EventContext)
export const useParasite = () => useContext(HabitatContext)

export function ParasiteProvider({ children }: { children: ReactNode }) {
  const { user, resolved, isConfirmed } = useViewer()
  const listener = user?.id ?? null
  const key = memoryKey(listener)
  const [habitat, setHabitat] = useState<Habitat | null>(null)
  const session = useRef<{ key: string; raw: string | null; habitat: Habitat } | null>(null)
  const isEnabled = useCallback(() => session.current?.key === key && session.current.habitat.memory.enabled, [key])

  useEffect(() => {
    if (!resolved) return
    function load() {
      let raw = null
      try { raw = localStorage.getItem(key) } catch { /* The current tab can still keep its memory. */ }
      const previous = session.current
      if (previous?.key === key && previous.raw === raw) return
      const memory = readMemory(raw)
      const next = { ...(memory.enabled && previous?.key === key ? previous.habitat : {}), memory }
      session.current = { key, raw, habitat: next }
      setHabitat(next)
    }
    const timer = window.setTimeout(load, 0)
    const sync = (event: StorageEvent) => {
      if (event.storageArea === localStorage && (event.key === key || event.key === null)) load()
    }
    window.addEventListener('storage', sync)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('storage', sync)
      session.current = null
    }
  }, [key, resolved])

  const commit = useCallback((change: (previous: Habitat) => Habitat) => {
    function apply() {
      const active = session.current
      if (active?.key !== key || !isConfirmed(listener)) return
      let { raw, habitat: previous } = active
      try {
        const latest = localStorage.getItem(key)
        if (latest !== raw) {
          const memory = readMemory(latest)
          previous = { ...(memory.enabled ? previous : {}), memory }
          raw = latest
        }
      } catch { /* The current tab can still keep its memory. */ }
      const next = change(previous)
      if (next === active.habitat) return
      if (next.memory !== previous.memory) {
        try {
          const serialized = JSON.stringify(next.memory)
          localStorage.setItem(key, serialized)
          raw = serialized
        } catch { /* The current tab can still keep its memory. */ }
      }
      session.current = { key, raw, habitat: next }
      setHabitat(next)
    }
    // Keep a listen from a second tab from overwriting a disable or another listen.
    if (navigator.locks) void navigator.locks.request(key, apply).catch(apply)
    else apply()
  }, [isConfirmed, key, listener])

  const report = useCallback((event: ParasiteEvent) => {
    if (!isConfirmed(listener)) return
    const now = Date.now()
    commit(previous => receiveEvent(previous, event, now))
  }, [commit, isConfirmed, listener])

  function setMode(mode: Mode) {
    commit(previous => ({
      ...(mode === 'hidden' ? {} : previous),
      memory: { ...previous.memory, enabled: mode !== 'hidden', walks: mode === 'walk' },
      visit: undefined,
    }))
  }

  const change = useCallback((update: (previous: Habitat) => Habitat) => {
    commit(previous => previous.memory.enabled ? update(previous) : previous)
  }, [commit])

  return <EventContext.Provider value={report}>
    <HabitatContext.Provider value={{ habitat, change, setMode, isEnabled }}>{children}</HabitatContext.Provider>
  </EventContext.Provider>
}
