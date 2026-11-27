import { expect, test, type Page } from '@playwright/test'
import type { components } from '@/lib/api/schema'

type View = components['schemas']['PlaylistView']
const first = 'c'.repeat(24)
const second = 'd'.repeat(24)
const owner = '0'.repeat(23) + '1'
const unavailable = 'e'.repeat(24)

function track(id: number) {
  return {
    _id: id.toString(16).padStart(24, '0'), name: `Track ${id}`, artist: `Artist ${id}`,
    picture: null, audio: `http://127.0.0.1:5300/static/audio/track-${id}.mp3`, listens: 0, duration: 20,
  }
}

function entry(id: number) {
  return { trackId: track(id)._id, track: track(id) }
}

async function mockLibrary(page: Page, count = 2) {
  const views = new Map<string, View>([
    [first, {
      id: first, ownerId: owner, name: 'First playlist', revision: 1, visibility: 'private',
      entries: count === 2 ? [entry(1), { trackId: unavailable, track: null }] : Array.from({ length: count }, () => entry(1)),
    }],
    [second, { id: second, ownerId: owner, name: 'Second playlist', revision: 1, visibility: 'private', entries: [entry(2)] }],
  ])
  const writes: { expectedRevision: number; trackIds: string[]; name: string }[] = []
  await page.route('**/api/playlists**', async (route) => {
    const request = route.request()
    const id = new URL(request.url()).pathname.split('/').at(-1)!
    if (id === 'playlists') {
      await route.fulfill({ json: { items: [...views.values()].map(({ id, name }) => ({ id, name })) } })
      return
    }
    const view = views.get(id)!
    if (request.method() === 'PUT') {
      const input = request.postDataJSON() as typeof writes[number]
      writes.push(input)
      if (input.expectedRevision !== view.revision) {
        await route.fulfill({ status: 409, json: {} })
        return
      }
      view.name = input.name.trim()
      view.revision++
      view.entries = input.trackIds.map((trackId) => ({ trackId, track: trackId === unavailable ? null : track(parseInt(trackId, 16)) }))
    }
    await route.fulfill({ json: view })
  })
  await page.goto('/playlists')
  await page.getByRole('button', { name: 'First playlist', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Название', exact: true })).toHaveValue('First playlist')
  return { views, writes }
}

test.beforeEach(async ({ context }) => {
  await context.addCookies([{ name: 'gurach_session', value: 'a'.repeat(43), domain: '127.0.0.1', path: '/', httpOnly: true }])
})

test('adds by artist, preserves a draft when canceling, and synchronizes the saved title', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const { writes } = await mockLibrary(page)
  const main = page.getByRole('main')
  const title = main.getByRole('textbox', { name: 'Название', exact: true })
  await expect(main.getByText('2. Недоступный трек', { exact: true })).toBeVisible()
  await expect(main.getByText(unavailable, { exact: true })).toHaveCount(0)
  await title.fill('Renamed playlist')
  await main.getByRole('button', { name: 'Добавить из каталога' }).click()
  const picker = page.getByRole('dialog', { name: 'Добавить из каталога' })
  const search = picker.getByRole('searchbox')
  await expect(search).toBeFocused()
  await search.fill('Artist 7')
  await picker.getByRole('button', { name: 'Добавить Track 7', exact: true }).press('Enter')
  await picker.getByRole('button', { name: 'Закрыть', exact: true }).click()
  await expect(main.getByText('3. Track 7', { exact: true })).toBeVisible()
  await expect(main.getByText('Есть несохранённые изменения')).toBeVisible()
  await expect(main.getByRole('button', { name: 'Воспроизвести', exact: true })).toBeDisabled()

  await main.getByRole('button', { name: 'Second playlist', exact: true }).click()
  const discard = page.getByRole('dialog', { name: 'Сбросить несохранённые изменения?' })
  await expect(discard.getByRole('button', { name: 'Отмена', exact: true })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(title).toHaveValue('Renamed playlist')
  await expect(main.getByText('3. Track 7', { exact: true })).toBeVisible()
  expect(writes).toHaveLength(0)
  const sessionCheck = page.waitForResponse((response) => response.url().endsWith('/api/auth/me'))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await sessionCheck
  await expect(title).toHaveValue('Renamed playlist')
  await expect(main.getByText('3. Track 7', { exact: true })).toBeVisible()

  await main.getByRole('button', { name: 'Сохранить название и порядок', exact: true }).click()
  await expect(main.getByText('Плейлист сохранён.', { exact: true })).toBeVisible()
  await expect(main.getByText('Есть несохранённые изменения')).toHaveCount(0)
  await expect(main.getByRole('button', { name: 'Renamed playlist', exact: true })).toHaveAttribute('aria-pressed', 'true')
  expect(writes).toEqual([{
    expectedRevision: 1, name: 'Renamed playlist', trackIds: [track(1)._id, unavailable, track(7)._id],
  }])
  await main.getByRole('button', { name: 'Second playlist', exact: true }).click()
  await expect(title).toHaveValue('Second playlist')
  const renamed = main.getByRole('button', { name: 'Renamed playlist', exact: true })
  await expect(renamed).toBeVisible()
  await title.fill('Discard this title')
  await renamed.click()
  await discard.getByRole('button', { name: 'Сбросить изменения', exact: true }).click()
  await expect(title).toHaveValue('Renamed playlist')
  expect(writes).toHaveLength(1)
})

test('keeps a draft after a revision conflict and loads a newer version only after confirmation', async ({ page }) => {
  const { views, writes } = await mockLibrary(page)
  const main = page.getByRole('main')
  const title = main.getByRole('textbox', { name: 'Название', exact: true })
  const save = main.getByRole('button', { name: 'Сохранить название и порядок', exact: true })
  await title.fill('Local draft')
  Object.assign(views.get(first)!, { name: 'Remote title', revision: 2 })
  await save.click()
  await expect(main.getByRole('alert')).toContainText('Плейлист изменён')
  await expect(title).toHaveValue('Local draft')
  await expect(save).toBeDisabled()

  const reload = main.getByRole('button', { name: 'Загрузить актуальную версию' })
  const discard = page.getByRole('dialog', { name: 'Сбросить несохранённые изменения?' })
  await reload.click()
  await discard.getByRole('button', { name: 'Отмена', exact: true }).click()
  await expect(title).toHaveValue('Local draft')
  await reload.click()
  await discard.getByRole('button', { name: 'Сбросить изменения', exact: true }).click()
  await expect(title).toHaveValue('Remote title')
  await expect(main.getByRole('button', { name: 'Remote title', exact: true })).toBeVisible()
  await title.fill('Fresh draft')
  await save.click()
  await expect(main.getByRole('button', { name: 'Fresh draft', exact: true })).toBeVisible()
  expect(writes.map(({ expectedRevision }) => expectedRevision)).toEqual([1, 2])

  await title.fill('Unsaved before navigation')
  await page.getByRole('navigation').getByRole('link', { name: 'Все треки', exact: true }).click()
  await discard.getByRole('button', { name: 'Отмена', exact: true }).click()
  await expect(title).toHaveValue('Unsaved before navigation')
  await page.getByRole('navigation').getByRole('link', { name: 'Все треки', exact: true }).click()
  await discard.getByRole('button', { name: 'Сбросить изменения', exact: true }).click()
  await expect(page).toHaveURL(/\/tracks$/)
})

test('rejects unavailable results and limits an existing playlist to 100 occurrences', async ({ page }) => {
  await mockLibrary(page, 99)
  await page.route('**/api/tracks/search?*', (route) => route.fulfill({
    json: { items: [track(3), { ...track(4), audio: null }], nextCursor: null },
  }))
  const browse = page.getByRole('button', { name: 'Добавить из каталога' })
  await browse.click()
  const picker = page.getByRole('dialog', { name: 'Добавить из каталога' })
  await picker.getByRole('searchbox').fill('Track')
  await expect(picker.getByRole('button', { name: 'Добавить Track 4', exact: true })).toBeDisabled()
  const add = picker.getByRole('button', { name: 'Добавить Track 3', exact: true })
  await add.click()
  await expect(add).toBeDisabled()
  await expect(picker.getByRole('status')).toContainText('не больше 100')
  await picker.getByRole('button', { name: 'Закрыть', exact: true }).click()
  await expect(page.getByText('100. Track 3', { exact: true })).toBeVisible()
  await expect(browse).toBeDisabled()
})
