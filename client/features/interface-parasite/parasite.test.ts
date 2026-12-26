import { describe, expect, it } from 'vitest'
import { forgottenIds, FORGOTTEN_AFTER, memoryKey, nestLevel, readMemory, receiveEvent, REACTION_DELAY, REACTION_INTERVAL, restingPose, type Habitat } from './parasite'
import { canVisit, familiarTrack, giveSign, modeOf, placeFor, VISIT_INTERVAL, weaveThread } from './parasite'

const start = 10_000
const id = (number: number) => number.toString(16).padStart(24, '0')
const listen = (number = 1, artist = 'North') => ({ type: 'listen' as const, id: id(number), artist })
const save = (number: number) => ({ type: 'save' as const, id: id(number) })
const initial = (): Habitat => ({ memory: readMemory(null) })

describe('sleeve dweller', () => {
  it('waits, explores a new artist, rests again and sleeps only when asked to', () => {
    const state = receiveEvent(initial(), listen(), start)
    expect(restingPose(state.cue, start, false, id(1))).toBe('idle')
    expect(restingPose(state.cue, start + REACTION_DELAY, false, id(1))).toBe('exploring')
    expect(restingPose(state.cue, start + REACTION_DELAY, false, id(2))).toBe('idle')
    expect(restingPose(state.cue, start + REACTION_DELAY, true, id(1))).toBe('sleeping')
    expect(restingPose(state.cue, state.cue!.end, false, id(1))).toBe('idle')
    const sameArtist = receiveEvent(state, listen(2, ' north '), start + REACTION_INTERVAL)
    expect(sameArtist.cue).toBe(state.cue)
  })

  it('limits bursts of reactions while accumulating repeat strands', () => {
    let state = receiveEvent(initial(), listen(), start)
    const firstCue = state.cue
    state = receiveEvent(state, listen(), start + 1)
    expect(nestLevel(state.memory, id(1))).toBe(1)
    expect(state.cue).toBe(firstCue)
    const next = start + REACTION_INTERVAL
    state = receiveEvent(state, listen(), next)
    expect(restingPose(state.cue, next + REACTION_DELAY, false, id(1))).toBe('nesting')
    const repeatCue = state.cue
    state = receiveEvent(state, listen(), next + 1)
    expect(nestLevel(state.memory, id(1))).toBe(2)
    for (let index = 2; index <= 20; index++) state = receiveEvent(state, listen(), next + index)
    expect(state.cue).toBe(repeatCue)
    expect(nestLevel(state.memory, id(1))).toBe(3)
    expect(nestLevel(state.memory, id(2))).toBe(0)
  })

  it('remembers old listens and still-saved favorites, oldest first and excluding the current track', () => {
    const played = receiveEvent(initial(), listen(2), start)
    const saved = receiveEvent(played, save(1), start - 1)
    const newer = receiveEvent(saved, listen(3), start + 500)
    const now = start + FORGOTTEN_AFTER
    expect(forgottenIds(newer.memory, new Set([id(1)]), now)).toEqual([id(1), id(2)])
    expect(forgottenIds(newer.memory, new Set(), now)).toEqual([id(2)])
    expect(forgottenIds(newer.memory, new Set([id(1)]), now, id(2))).toEqual([id(1)])
    expect(nestLevel(saved.memory, id(1))).toBe(0)
    expect(nestLevel(receiveEvent(saved, listen(1), now).memory, id(1))).toBe(0)
  })

  it('bounds local memory and ignores all signals while switched off', () => {
    let state = initial()
    for (let index = 1; index <= 50; index++) state = receiveEvent(state, listen(index, String(index)), start + index)
    expect(state.memory.tracks).toHaveLength(24)
    expect(state.memory.artists).toHaveLength(24)
    expect(state.memory.tracks[0].id).toBe(id(50))
    const off = { memory: { ...state.memory, enabled: false } }
    const restored = { memory: readMemory(JSON.stringify(off.memory)) }
    expect(receiveEvent(restored, listen(), start)).toBe(restored)
    expect(receiveEvent(restored, save(1), start)).toBe(restored)
    expect(forgottenIds(restored.memory, new Set(), start + FORGOTTEN_AFTER)).toEqual([])
    expect(nestLevel(restored.memory, id(50))).toBe(0)
    expect(new Set([memoryKey(null), memoryKey(id(1)), memoryKey(id(2))]).size).toBe(3)
    expect(readMemory('broken')).toEqual(initial().memory)
  })

  it('preserves an old shelf or hidden preference and bounds the window for one supported visit', () => {
    const old = readMemory(JSON.stringify({ enabled: true, tracks: [], artists: [] }))
    expect(modeOf(old)).toBe('home')
    expect(modeOf(readMemory(JSON.stringify({ enabled: false })))).toBe('hidden')
    const state = receiveEvent({ memory: { ...old, walks: true } }, listen(), start)
    expect(modeOf(readMemory(JSON.stringify(state.memory)))).toBe('walk')
    expect(canVisit(state.visit!, placeFor('/tracks'), undefined, start + 1)).toBe(true)
    expect(canVisit(state.visit!, placeFor('/player'), undefined, start + 1)).toBe(false)
    expect(canVisit(state.visit!, placeFor('/tracks'), start, start + 1)).toBe(false)
    expect(canVisit(state.visit!, placeFor('/tracks'), start - VISIT_INTERVAL, start + 60_000)).toBe(false)
    expect(receiveEvent(state, save(2), start + 1).visit?.place).toBe('favorites')
  })

  it('uses an optional thread to choose a corner only after a separate real listen', () => {
    const first = { ...listen(), playbackId: 'first' }
    const state = receiveEvent(initial(), first, start)
    expect(receiveEvent(state, first, start + 1)).toBe(state)
    expect(weaveThread(state, id(1), 'right')).toBe(state)
    const repeated = receiveEvent(state, { ...first, playbackId: 'second' }, start + 10_000)
    const woven = weaveThread(repeated, id(1), 'right')
    expect(nestLevel(woven.memory, id(1))).toBe(1)
    expect(woven.memory.tracks[0].corner).toBe('right')
    expect(weaveThread(woven, id(1), 'left')).toBe(woven)
    expect(readMemory(JSON.stringify(woven.memory)).tracks[0].corner).toBe('right')
  })

  it('uses temporary signs without changing the chronological search order', () => {
    const a = receiveEvent(initial(), listen(1), start)
    const b = receiveEvent(a, listen(2, 'South'), start + 1)
    const now = start + FORGOTTEN_AFTER + 1
    const preferred = giveSign(b.memory, 'artist', 'south', now)
    const tracks = [{ artist: 'North' }, { artist: 'South' }]
    expect(forgottenIds(preferred, new Set(), now)).toEqual([id(1), id(2)])
    expect(familiarTrack(tracks, preferred, now)).toBe(tracks[1])
    const skipped = giveSign(preferred, 'skip', id(1), now)
    expect(forgottenIds(skipped, new Set(), now)).toEqual([id(2)])
    expect(forgottenIds(skipped, new Set(), now + FORGOTTEN_AFTER)).toEqual([id(1), id(2)])
    expect(familiarTrack(tracks, skipped, now + FORGOTTEN_AFTER)).toBe(tracks[0])
  })
})
