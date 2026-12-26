import { expect, test, type Page } from '@playwright/test'

test.use({ serviceWorkers: 'block' })

const firstTrackWearKey = 'gurach:guest-artwork-wear:000000000000000000000001'
const guestIdentityKey = 'gurach:guest-artwork-wear-identity'

async function openFirstTrack(page: Page) {
  await page.getByRole('button', { name: 'Играть Track 1', exact: true }).click()
  await page.getByRole('contentinfo').getByRole('button', { name: 'Пауза', exact: true }).click()
  await page.getByRole('button', { name: 'Открыть полноэкранный плеер' }).click()
  await expect(page.getByRole('heading', { name: 'Track 1', exact: true })).toBeVisible()
}

test('guest cover wears from actual playback, retains its marks, and can be reset', async ({ page }, info) => {
  await page.goto('/tracks')
  await openFirstTrack(page)
  await page.getByRole('button', { name: /^Повтор выключен/ }).click()
  await page.getByRole('button', { name: /^Повтор всей очереди/ }).click()
  await expect(page.getByRole('button', { name: /^Повтор одного трека/ })).toHaveAttribute('aria-pressed', 'true')

  const copy = page.getByRole('region', { name: 'Моя копия' })
  const marks = page.locator('[data-wear-level]')
  await expect(copy.getByRole('status')).toHaveText('Моя копия · Без износа')
  const audio = page.locator('audio')
  const play = page.getByRole('button', { name: 'Играть', exact: true })
  await audio.evaluate((node: HTMLAudioElement) => { node.playbackRate = 4 })
  await play.click()
  await expect(marks).toHaveAttribute('data-wear-level', '1', { timeout: 15_000 })
  await audio.evaluate((node: HTMLAudioElement) => node.pause())
  const pattern = await marks.getAttribute('style')
  await page.screenshot({ path: info.outputPath('wear-desktop.png') })

  await copy.getByRole('button', { name: 'Моя копия' }).focus()
  await page.keyboard.press('Tab')
  await expect(copy.getByRole('button', { name: 'Оригинал' })).toHaveCSS('outline-style', 'solid')
  await page.keyboard.press('Enter')
  await expect(marks).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('original-desktop.png') })
  await copy.getByRole('button', { name: 'Моя копия' }).click()
  await expect(marks).toHaveAttribute('style', pattern!)
  await page.reload()
  await expect(marks).toHaveAttribute('style', pattern!)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 568 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await expect(marks).toHaveCSS('animation-name', 'none')
  await page.screenshot({ path: info.outputPath('wear-mobile.png'), fullPage: true })

  await copy.getByRole('button', { name: 'Сбросить износ' }).click()
  await expect(copy.getByRole('status')).toHaveText('Моя копия · Без износа')
  await expect(marks).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Track 1', exact: true })).toBeVisible()
  await expect(copy.getByRole('status')).toHaveText('Моя копия · Без износа')
  const position = page.getByRole('slider', { name: 'Позиция воспроизведения' })
  await expect(position).toBeEnabled()
  await position.press('Home')
  await expect.poll(() => audio.evaluate((node: HTMLAudioElement) => !node.seeking && node.currentTime < 0.1)).toBe(true)
  await audio.evaluate((node: HTMLAudioElement) => { node.playbackRate = 4 })
  await play.click()
  await expect(marks).toHaveAttribute('style', pattern!, { timeout: 15_000 })
  await audio.evaluate((node: HTMLAudioElement) => { node.pause(); node.playbackRate = 1 })

  await page.getByRole('button', { name: 'Следующий' }).click()
  await expect(page.getByRole('heading', { name: 'Track 2', exact: true })).toBeVisible()
  await expect(copy.getByRole('status')).toHaveText('Моя копия · Без износа')
  await expect(position).toBeEnabled()
  await position.press('Home')
  await page.getByRole('button', { name: 'Предыдущий' }).click()
  await expect(page.getByRole('heading', { name: 'Track 1', exact: true })).toBeVisible()
  await expect(marks).toHaveAttribute('style', pattern!)
})

test('guest tabs share the pattern and reset legacy wear after a quota failure', async ({ page, context }) => {
  await page.goto('/tracks')
  const legacy = JSON.stringify({ seen: ['one', 'two', 'three', 'four', 'five'], count: 5 })
  await page.evaluate(({ key, value }) => localStorage.setItem(key, value), { key: firstTrackWearKey, value: legacy })
  await openFirstTrack(page)
  const other = await context.newPage()
  await other.goto('/player')

  const copy = page.getByRole('region', { name: 'Моя копия' })
  const otherCopy = other.getByRole('region', { name: 'Моя копия' })
  const marks = page.locator('[data-wear-level]')
  await expect(marks).toHaveAttribute('data-wear-level', '2')
  const pattern = await marks.getAttribute('style')
  await expect(other.locator('[data-wear-level]')).toHaveAttribute('style', pattern!)
  const identity = await page.evaluate(key => localStorage.getItem(key), guestIdentityKey)

  await other.evaluate((key) => {
    const write = Storage.prototype.setItem
    Storage.prototype.setItem = function (storageKey, value) {
      if (storageKey === key) throw new DOMException('Storage full', 'QuotaExceededError')
      return write.call(this, storageKey, value)
    }
  }, firstTrackWearKey)
  await otherCopy.getByRole('button', { name: 'Сбросить износ' }).click()
  await expect(otherCopy.getByRole('status')).toHaveText('Не удалось сбросить износ обложки.')
  await expect(copy.getByRole('status')).toHaveText('Моя копия · Заметный износ')
  expect(await other.evaluate(key => localStorage.getItem(key), firstTrackWearKey)).toBe(legacy)

  await other.reload()
  await otherCopy.getByRole('button', { name: 'Сбросить износ' }).click()
  await expect(otherCopy.getByRole('status')).toHaveText('Моя копия · Без износа')
  await expect(copy.getByRole('status')).toHaveText('Моя копия · Без износа')
  expect(await page.evaluate(key => localStorage.getItem(key), guestIdentityKey)).toBe(identity)
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), firstTrackWearKey)).toMatchObject({
    version: 2, count: 0, seen: [],
  })
})
