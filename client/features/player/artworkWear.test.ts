import { expect, it, vi } from 'vitest'
import { artworkWearLevel, artworkWearPattern, guestWearCount, guestWearEventId, updateGuestWear } from './artworkWear'

const wearKey = 'gurach:guest-artwork-wear:track'
const playback = (index: number) => index.toString(16).padStart(8, '0') + '-0000-4000-8000-000000000000'
const event = (index: number, time = index) => guestWearEventId(playback(index), time)

function memoryStorage() {
  const data = new Map<string, string>()
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value) },
  } as Storage
}

it('keeps each playback id accounted for after a guest resets the copy', () => {
  const storage = memoryStorage()
  expect(guestWearCount(storage, 'track')).toBe(0)
  expect(updateGuestWear(storage, 'track', event(1))).toBe(true)
  expect(updateGuestWear(storage, 'track', event(1))).toBe(false)
  expect(guestWearCount(storage, 'track')).toBe(1)
  expect(guestWearCount(storage, 'another-track')).toBe(0)
  updateGuestWear(storage, 'track', null)
  expect(updateGuestWear(storage, 'track', event(1))).toBe(false)
  expect(guestWearCount(storage, 'track')).toBe(0)
  updateGuestWear(storage, 'track', event(2))
  expect(guestWearCount(storage, 'track')).toBe(1)
})

it('bounds playback history and rejects evicted ids after resetting', () => {
  const storage = memoryStorage()
  for (let index = 1; index <= 150; index++) {
    expect(updateGuestWear(storage, 'track', event(index))).toBe(true)
  }
  expect(JSON.parse(storage.getItem(wearKey)!).seen).toHaveLength(64)
  expect(guestWearCount(storage, 'track')).toBe(150)
  updateGuestWear(storage, 'track', null)
  expect(updateGuestWear(storage, 'track', event(1))).toBe(false)
  expect(updateGuestWear(storage, 'track', event(150))).toBe(false)
  expect(guestWearCount(storage, 'track')).toBe(0)
  expect(updateGuestWear(storage, 'track', event(152))).toBe(true)
  expect(updateGuestWear(storage, 'track', event(151, 152))).toBe(true)
  expect(guestWearCount(storage, 'track')).toBe(2)
})

it('preserves the legacy count and retires UUIDs from the legacy format', () => {
  const storage = memoryStorage()
  const seen = Array.from({ length: 200 }, (_, index) => playback(index))
  storage.setItem(wearKey, JSON.stringify({ seen, count: 18 }))
  expect(guestWearCount(storage, 'track')).toBe(18)
  expect(updateGuestWear(storage, 'track', playback(1))).toBe(false)
  expect(updateGuestWear(storage, 'track', event(200))).toBe(true)
  expect(guestWearCount(storage, 'track')).toBe(19)
  expect(JSON.parse(storage.getItem(wearKey)!).seen).toEqual([event(200)])
  updateGuestWear(storage, 'track', null)
  expect(updateGuestWear(storage, 'track', playback(1))).toBe(false)
  expect(guestWearCount(storage, 'track')).toBe(0)
})

it('leaves stored wear intact when storage rejects a write and allows a retry', () => {
  const storage = memoryStorage()
  updateGuestWear(storage, 'track', event(1))
  const before = storage.getItem(wearKey)
  const write = vi.spyOn(storage, 'setItem').mockImplementation(() => {
    throw new DOMException('Storage full', 'QuotaExceededError')
  })
  expect(() => updateGuestWear(storage, 'track', event(2))).toThrow('Storage full')
  expect(() => updateGuestWear(storage, 'track', null)).toThrow('Storage full')
  expect(storage.getItem(wearKey)).toBe(before)
  write.mockRestore()
  expect(updateGuestWear(storage, 'track', event(2))).toBe(true)
  expect(guestWearCount(storage, 'track')).toBe(2)
})

it('changes degree at the thresholds and reproduces a listener’s pattern for the same track', () => {
  expect([0, 1, 4, 5, 14, 15, 100].map(artworkWearLevel)).toEqual([0, 1, 1, 2, 2, 3, 3])
  const pattern = artworkWearPattern('listener', 'track')
  expect(artworkWearPattern('listener', 'track')).toEqual(pattern)
  expect(artworkWearPattern('other-listener', 'track')).not.toEqual(pattern)
  expect(artworkWearPattern('listener', 'other-track')).not.toEqual(pattern)
})
