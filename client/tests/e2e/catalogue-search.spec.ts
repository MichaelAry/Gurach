import { expect, test } from '@playwright/test'

const track = (id: number, name: string) => ({
  _id: id.toString(16).padStart(24, '0'), name, artist: 'Search artist',
  audio: `/audio/track-${id}.mp3`, picture: '', listens: 0, duration: 60,
})

test('search requests start after one debounce interval and coalesce typing', async ({ page }) => {
  const queries: string[] = []
  await page.route('**/api/tracks/search?*', async (route) => {
    queries.push(new URL(route.request().url()).searchParams.get('nameOrArtist') ?? '')
    await route.fulfill({ json: { items: [track(1, 'Found track')], nextCursor: null } })
  })
  const clockStart = new Date('2024-12-10T08:00:00Z')
  await page.clock.install({ time: clockStart })
  await page.goto('/tracks')
  const input = page.getByRole('searchbox', { name: 'Поиск по названию или исполнителю' })
  await expect(input).toBeVisible()
  await page.clock.pauseAt(new Date(clockStart.getTime() + 60_000))
  await input.fill('Fir')
  await page.clock.runFor(200)
  await input.fill('First')
  await page.clock.runFor(299)
  expect(queries).toEqual([])
  await page.clock.runFor(1)
  // The clock stays paused: an additional debounce in the hook cannot fire.
  await expect.poll(() => queries).toEqual(['First'])
  await expect(page.getByRole('link', { name: 'Found track', exact: true })).toBeVisible()
})

test('aborts old searches and keeps the newest results when an old response arrives late', async ({ page }) => {
  let releaseOld!: () => void
  const oldResponse = new Promise<void>((resolve) => { releaseOld = resolve })
  let oldStarted = false
  await page.route('**/api/tracks/search?*', async (route) => {
    const query = new URL(route.request().url()).searchParams.get('nameOrArtist')
    if (query === 'Old') {
      oldStarted = true
      await oldResponse
    }
    await route.fulfill({ json: { items: [track(1, query === 'Old' ? 'Old result' : 'New result')], nextCursor: null } })
  })
  await page.goto('/tracks')
  const input = page.getByRole('searchbox')
  await input.fill('Old')
  await expect.poll(() => oldStarted).toBe(true)
  const aborted = page.waitForEvent('requestfailed', (request) => request.url().includes('nameOrArtist=Old'))
  await input.fill('New')
  await aborted
  await expect(page.getByRole('link', { name: 'New result', exact: true })).toBeVisible()
  releaseOld()
  await expect(page.getByRole('link', { name: 'Old result', exact: true })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'New result', exact: true })).toBeVisible()
})

test('retries failed pages, clears search, and restores filters with back and forward', async ({ page }) => {
  let failNextPage = true
  await page.route('**/api/tracks/search?*', async (route) => {
    const params = new URL(route.request().url()).searchParams
    if (params.has('cursor') && failNextPage) {
      failNextPage = false
      await route.fulfill({ status: 503, json: {} })
      return
    }
    const query = params.get('nameOrArtist')
    await route.fulfill({ json: params.has('cursor')
      ? { items: [track(2, 'Second result')], nextCursor: null }
      : { items: [track(1, `${query} result`)], nextCursor: 'next' } })
  })
  await page.goto('/tracks')
  const input = page.getByRole('searchbox')
  await input.fill('First')
  await expect(page.getByRole('link', { name: 'First result', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Загрузить ещё', exact: true }).click()
  await page.getByRole('button', { name: 'Повторить', exact: true }).click()
  await expect(page.getByRole('link', { name: 'First result', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Second result', exact: true })).toBeVisible()

  await page.evaluate(() => window.history.pushState(null, '', '/tracks?query=Other'))
  await expect(input).toHaveValue('Other')
  await expect(page.getByRole('link', { name: 'Other result', exact: true })).toBeVisible()
  await page.goBack()
  await expect(input).toHaveValue('First')
  await expect(page.getByRole('link', { name: 'First result', exact: true })).toBeVisible()
  await page.goForward()
  await expect(input).toHaveValue('Other')
  await expect(page.getByRole('link', { name: 'Other result', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Очистить поиск', exact: true }).click()
  await expect(input).toHaveValue('')
  await expect(page).toHaveURL(/\/tracks$/)
  await expect(page.getByRole('link', { name: 'Track 1', exact: true })).toBeVisible()
})

test('keeps long track rows usable with the keyboard on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  const name = 'Very long track title '.repeat(8).trim()
  const artist = 'Very long artist name '.repeat(8).trim()
  await page.route('**/api/tracks/search?*', (route) => route.fulfill({
    json: { items: [{ ...track(1, name), artist }], nextCursor: null },
  }))
  await page.goto('/tracks?query=long')
  const title = page.getByRole('link', { name, exact: true })
  const trigger = page.getByRole('button', { name: `Другие действия: ${name}`, exact: true })
  const selection = page.getByRole('button', { name: 'Выбрать треки', exact: true })
  const checkbox = page.getByRole('checkbox', { name: `Выбрать ${name}`, exact: true })
  const menu = page.getByRole('menu')

  await expect(title).toBeVisible()
  await expect(checkbox).toHaveCount(0)
  await selection.press('Space')
  await expect(selection).toHaveAttribute('aria-pressed', 'true')
  await checkbox.press('Space')
  await expect(checkbox).toBeChecked()
  await page.keyboard.press('Tab')
  await expect(title).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(trigger).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(menu.getByRole('menuitem', { name: 'Войти, чтобы добавить в избранное' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(menu.getByRole('menuitem', { name: 'Скачать трек' })).toBeFocused()
  const queueAction = menu.getByRole('menuitem', { name: 'Добавить в очередь' })
  await expect(queueAction).toBeEnabled()
  await page.keyboard.press('ArrowDown')
  await expect(queueAction).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()

  const artistText = page.getByText(artist, { exact: true })
  const menuLeft = (await trigger.boundingBox())!.x
  for (const text of [title, artistText]) {
    const box = (await text.boundingBox())!
    expect(box.width).toBeGreaterThan(80)
    expect(box.x + box.width).toBeLessThanOrEqual(menuLeft)
  }
  await expect.poll(() => page.evaluate(() => {
    const root = document.documentElement
    return root.scrollWidth - root.clientWidth
  })).toBeLessThanOrEqual(0)

  await selection.press('Space')
  await expect(checkbox).toHaveCount(0)
  await selection.press('Space')
  await expect(checkbox).not.toBeChecked()
})
