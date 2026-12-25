import { expect, test } from '@playwright/test'
import { openTrackActions } from './track-actions'
import { FORGOTTEN_AFTER, memoryKey } from '../../features/interface-parasite/parasite'

test('the sleeve dweller sleeps, listens, builds a nest and finds a playable old track', async ({ page }, info) => {
  test.setTimeout(90_000)
  const guestKey = memoryKey(null)
  await page.addInitScript(({ key, age }) => {
    if (!localStorage.getItem('gurach:guest-queue')) {
      localStorage.setItem('gurach:guest-queue', JSON.stringify({
        version: 1, snapshot: { revision: 1, capacity: 100, entries: [], updatedAt: null },
      }))
    }
    if (localStorage.getItem(key)) return
    const playedAt = Date.now() - age
    localStorage.setItem(key, JSON.stringify({ enabled: true, artists: [], tracks: [
      { id: 'f'.repeat(24), playedAt: playedAt - 100, savedAt: 0, repeats: 0 },
      { id: '2'.padStart(24, '0'), playedAt, savedAt: 0, repeats: 0 },
    ] }))
  }, { key: guestKey, age: FORGOTTEN_AFTER + 60_000 })
  const perch = page.locator('.parasite-perch')
  const nest = page.locator('[data-nest-level]')
  const audio = page.locator('audio')
  const shelf = page.locator('.parasite-shelf[data-place="home"]')
  const dock = page.getByRole('complementary', { name: 'Обитатель обложки' })
  const greet = page.getByRole('button', { name: 'Поздороваться с обитателем' })
  const oldest = dock.getByRole('button', { name: 'Найди самую давнюю' })

  await page.goto('/player')
  await expect(perch).toHaveAttribute('data-pose', 'sleeping')
  await page.screenshot({ path: info.outputPath('dweller-asleep.png'), fullPage: true })
  await shelf.getByRole('button', { name: 'Гуляет' }).click()
  await expect(shelf.getByRole('button', { name: 'Гуляет' })).toHaveAttribute('aria-pressed', 'true')
  const repeat = page.getByRole('button', { name: /Переключить режим повтора/ })
  await repeat.click()
  await repeat.click()
  await expect(repeat).toHaveAccessibleName(/Повтор одного трека/)

  await page.goto('/tracks')
  await page.getByRole('button', { name: 'Играть Track 1', exact: true }).click()
  await page.getByRole('button', { name: 'Открыть полноэкранный плеер' }).click()
  await expect.poll(() => audio.evaluate((element: HTMLAudioElement) => element.paused)).toBe(false)
  await audio.evaluate((element: HTMLAudioElement) => { element.playbackRate = 4 })
  await expect(perch).toHaveAttribute('data-pose', 'exploring', { timeout: 12_000 })
  await expect(nest).toHaveCount(0)
  await expect(nest).toHaveAttribute('data-nest-level', '1', { timeout: 12_000 })
  await expect(perch).toHaveAttribute('data-pose', 'nesting')
  await expect(nest).toHaveAttribute('data-nest-level', '2', { timeout: 18_000 })
  await page.getByRole('button', { name: 'Пауза', exact: true }).click()
  await expect.poll(() => audio.evaluate((element: HTMLAudioElement) => element.paused)).toBe(true)
  await expect(nest).toHaveCSS('pointer-events', 'none')
  await greet.focus()
  await page.keyboard.press('Enter')
  await dock.getByRole('button', { name: 'Вплести в правый угол' }).press('Enter')
  await expect(nest).toHaveAttribute('data-corner', 'right')
  await expect(nest).toHaveAttribute('data-nest-level', '2')
  await expect(greet).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(oldest).toHaveCount(0)
  const copy = page.getByRole('region', { name: 'Моя копия' })
  await copy.getByRole('button', { name: 'Оригинал' }).click()
  await expect(nest).toHaveCount(0)
  await copy.getByRole('button', { name: 'Моя копия' }).click()
  await expect(nest).toHaveAttribute('data-corner', 'right')
  await page.screenshot({ path: info.outputPath('dweller-nest.png'), fullPage: true })

  await page.clock.install()
  await page.getByRole('link', { name: 'Свернуть плеер' }).click()
  await expect(page).toHaveURL(/\/tracks$/)
  await expect(greet).toBeVisible()
  await expect(page.locator('[data-place="catalogue"] .parasite-perch')).toHaveCount(1)

  let failFirst = true
  await page.route('**/api/tracks/resolve', async (route) => {
    const ids = route.request().postDataJSON()?.ids as string[] | undefined
    if (failFirst && ids?.includes('f'.repeat(24))) { failFirst = false; await route.fulfill({ status: 503, json: {} }); return }
    await route.continue()
  })
  await greet.focus()
  await page.clock.fastForward(21_000)
  await expect(greet).toBeFocused()
  await greet.press('Enter')
  await expect(greet).toHaveCSS('outline-style', 'solid')
  await oldest.click()
  await expect(dock.getByRole('status')).toHaveText(/Не удалось проверить каталог/)
  await dock.getByRole('button', { name: 'Повторить', exact: true }).click()
  const found = dock.getByRole('button', { name: 'Track 2 · Artist 2' })
  await expect(found).toBeVisible()
  let resumeConfirmation!: () => void
  const confirmation = new Promise<void>(resolve => { resumeConfirmation = resolve })
  await page.route('**/api/auth/me', async route => { await confirmation; await route.continue().catch(() => {}) })
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(dock).toHaveCount(0)
  resumeConfirmation()
  await expect(found).toBeVisible()
  await expect(perch).toHaveAttribute('data-pose', 'found')
  await expect(audio).toHaveAttribute('src', /track-1\.mp3$/)
  expect(await audio.evaluate((element: HTMLAudioElement) => element.paused)).toBe(true)

  await page.emulateMedia({ reducedMotion: 'reduce' })
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 640 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await expect(perch.locator('.parasite-gait')).toHaveCSS('animation-name', 'none')
  await page.screenshot({ path: info.outputPath('dweller-found-mobile.png'), fullPage: true })
  await found.click()
  await expect(page).toHaveURL(/\/tracks\/0+2$/)
  await expect(shelf).toHaveCount(0)
  await expect(page.locator('[data-place="track"] .parasite-perch')).toHaveAttribute('data-pose', 'found')
  await expect(found).toBeVisible()
  await expect(audio).toHaveAttribute('src', /track-1\.mp3$/)
  expect(await audio.evaluate((element: HTMLAudioElement) => element.paused)).toBe(true)
  await dock.getByRole('button', { name: 'Оставить на полке' }).click()
  await expect(greet).toHaveCount(0)
  const invite = dock.getByRole('button', { name: 'Позвать обитателя сюда' })
  await invite.click()
  await expect(greet).toBeVisible()
  await dock.getByRole('button', { name: 'Отправить домой' }).click()
  await expect(invite).toBeFocused()

  await page.getByRole('button', { name: 'Открыть полноэкранный плеер' }).click()
  await expect(shelf.getByRole('button', { name: 'На полке лежит находка' })).toBeVisible()
  await page.reload()
  await expect(nest).toHaveAttribute('data-corner', 'right')
  await expect(shelf.getByRole('button', { name: 'Гуляет' })).toBeVisible()
  await shelf.getByRole('button', { name: 'На полке лежит находка' }).click()
  await page.route('**/api/tracks/resolve', async route => {
    const id = '2'.padStart(24, '0')
    if (JSON.stringify(route.request().postDataJSON()?.ids) === JSON.stringify([id])) {
      await route.fulfill({ json: { items: [{ trackId: id, track: null, availability: 'unavailable', reason: 'deleted' }] } })
      return
    }
    await route.fallback()
  })
  await shelf.getByRole('button', { name: 'Открыть находку с полки' }).click()
  await expect(shelf.getByRole('status')).toHaveText('Эта запись больше недоступна.')
  await expect(shelf.getByRole('button', { name: 'Открыть находку с полки' })).toHaveCount(0)

  const secondTab = await page.context().newPage()
  await secondTab.goto('/player')
  await secondTab.getByRole('button', { name: 'Скрыть обитателя' }).click()
  await expect(shelf.getByRole('button', { name: 'Показать обитателя' })).toBeVisible()
  await secondTab.close()
  await expect(nest).toHaveCount(0)
  await expect(perch).toHaveCount(0)
  await page.reload()
  await expect(shelf.getByRole('button', { name: 'Показать обитателя' })).toBeVisible()
  await expect(perch).toHaveCount(0)

  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/login?returnTo=/player')
  await page.getByLabel('Имя пользователя').fill('fixture_other')
  await page.getByLabel('Пароль').fill('fixture password long')
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  await expect(page).toHaveURL(/\/player$/)
  await page.getByRole('button', { name: 'Оставить очередь аккаунта' }).click()
  await greet.click()
  await oldest.click()
  await expect(shelf.getByRole('status')).toHaveText('Доступных забытых треков пока нет.')
  await expect(nest).toHaveCount(0)
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!).enabled, guestKey)).toBe(false)
})


test('the dweller folds a label from a confirmed favorite and keeps it on the shelf', async ({ page }, info) => {
  await page.goto('/login?returnTo=/player')
  await page.getByLabel('Имя пользователя').fill('fixture_other')
  await page.getByLabel('Пароль').fill('fixture password long')
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  await page.getByRole('button', { name: 'Гуляет' }).click()
  await page.getByRole('link', { name: 'Свернуть плеер' }).click()
  await expect(page).toHaveURL(/\/tracks$/)
  const menu = await openTrackActions(page, 'Track 3')
  const save = menu.getByRole('menuitem', { name: 'Добавить в избранное', exact: true })
  const unsave = menu.getByRole('menuitem', { name: 'Убрать из избранного', exact: true })
  await expect(save.or(unsave)).toBeEnabled()
  if (await unsave.isVisible()) {
    await unsave.click()
    await openTrackActions(page, 'Track 3')
  }
  await save.click()
  await openTrackActions(page, 'Track 3')
  await expect(unsave).toBeEnabled()
  await page.keyboard.press('Escape')
  await page.getByRole('navigation').getByRole('link', { name: 'Избранное' }).click()
  const dock = page.getByRole('complementary', { name: 'Обитатель обложки' })
  await expect(dock.locator('.parasite-perch')).toHaveAttribute('data-pose', 'carrying')
  await dock.getByRole('button', { name: 'Поздороваться с обитателем' }).click()
  await dock.getByRole('button', { name: 'Посмотреть новый ярлык' }).click()
  await expect(dock.getByRole('button', { name: 'Track 3 · Artist 3' })).toBeVisible()
  await page.screenshot({ path: info.outputPath('dweller-label.png'), fullPage: true })
  await dock.getByRole('button', { name: 'Сложить и отнести домой' }).click()
  await page.getByRole('button', { name: 'Открыть полноэкранный плеер' }).click()
  const shelf = page.locator('.parasite-shelf[data-place="home"]')
  await shelf.getByRole('button', { name: 'Поздороваться с обитателем' }).click()
  await shelf.getByRole('button', { name: 'Бумажный уголок 1', exact: true }).click()
  await expect(shelf.getByRole('button', { name: 'Track 3 · Artist 3' })).toBeVisible()
  await shelf.getByRole('button', { name: 'Убрать бумажный уголок 1' }).click()
  await expect(shelf.getByRole('button', { name: 'Бумажный уголок 1', exact: true })).toHaveCount(0)
  await expect(shelf.getByRole('button', { name: 'Track 3 · Artist 3' })).toHaveCount(0)
})

test('rechecks a candidate if it starts playing while the dweller is searching', async ({ page }) => {
  const ids = [2, 3].map(number => String(number).padStart(24, '0'))
  await page.addInitScript(({ key, ids, age }) => {
    if (localStorage.getItem(key)) return
    localStorage.setItem(key, JSON.stringify({ version: 2, enabled: true, walks: true,
      tracks: ids.map((id, index) => ({ id, playedAt: Date.now() - age + index, savedAt: 0, repeats: 0 })),
    }))
  }, { key: memoryKey(null), ids, age: FORGOTTEN_AFTER + 60_000 })
  await page.goto('/tracks')
  const dock = page.getByRole('complementary', { name: 'Обитатель обложки' })
  await dock.getByRole('button', { name: 'Позвать обитателя сюда' }).click()
  await dock.getByRole('button', { name: 'Поздороваться с обитателем' }).click()
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/tracks/resolve', async route => {
    if (JSON.stringify(route.request().postDataJSON()?.ids) === JSON.stringify(ids)) await held
    await route.continue().catch(() => {})
  })
  await dock.getByRole('button', { name: 'Найди самую давнюю' }).click()
  await expect(dock.getByRole('status')).toHaveText('Перебирает старые треки…')
  await page.getByRole('button', { name: 'Играть Track 2', exact: true }).click()
  await expect(page.locator('audio')).toHaveAttribute('src', /track-2\.mp3$/)
  release()
  await expect(dock.getByRole('button', { name: 'Track 3 · Artist 3' })).toBeVisible()
  await expect(dock.getByRole('button', { name: 'Track 2 · Artist 2' })).toHaveCount(0)
})

test('a long pause curls the dweller up until playback resumes', async ({ page }) => {
  await page.clock.install()
  await page.goto('/tracks')
  await page.getByRole('button', { name: 'Играть Track 1', exact: true }).click()
  await page.getByRole('button', { name: 'Открыть полноэкранный плеер' }).click()
  const pause = page.getByRole('button', { name: 'Пауза', exact: true })
  await pause.click()
  await expect(page.locator('audio')).toHaveJSProperty('paused', true)
  await page.clock.fastForward(62_000)
  const perch = page.locator('.parasite-perch')
  await expect(perch).toHaveAttribute('data-pose', 'sleeping')
  await page.getByRole('button', { name: 'Играть', exact: true }).click()
  await expect(perch).toHaveAttribute('data-pose', 'idle')
  await pause.click()
  await expect(perch).toHaveAttribute('data-pose', 'idle')
})

test('signing out during a lookup does not show its result to the guest', async ({ page }) => {
  const candidate = '5'.padStart(24, '0')
  await page.addInitScript(({ key, candidateId, age }) => {
    if (localStorage.getItem(key)) return
    localStorage.setItem(key, JSON.stringify({ enabled: true, artists: [], tracks: [
      { id: candidateId, playedAt: Date.now() - age, savedAt: 0, repeats: 0 },
    ] }))
  }, { key: memoryKey('2'.padStart(24, '0')), candidateId: candidate, age: FORGOTTEN_AFTER + 60_000 })
  await page.goto('/login?returnTo=/player')
  await page.getByLabel('Имя пользователя').fill('fixture_other')
  await page.getByLabel('Пароль').fill('fixture password long')
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  const dock = page.getByRole('complementary', { name: 'Обитатель обложки' })
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/tracks/resolve', async route => {
    if (route.request().postDataJSON()?.ids?.includes(candidate)) await held
    await route.continue().catch(() => {})
  })
  await dock.getByRole('button', { name: 'Поздороваться с обитателем' }).click()
  await dock.getByRole('button', { name: 'Найди самую давнюю' }).click()
  await expect(dock.getByRole('status')).toHaveText('Перебирает старые треки…')
  await page.route('**/api/auth/me', route => route.fulfill({ status: 401, json: {} }))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(dock.getByRole('status')).toHaveCount(0)
  release()
  await dock.getByRole('button', { name: 'Поздороваться с обитателем' }).click()
  await dock.getByRole('button', { name: 'Найди самую давнюю' }).click()
  await expect(dock.getByRole('status')).toHaveText('Доступных забытых треков пока нет.')
})

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

  test('drags a real repeat thread into a corner by touch', async ({ page, context }) => {
    await page.addInitScript(key => {
      if (localStorage.getItem(key)) return
      localStorage.setItem(key, JSON.stringify({ enabled: true, tracks: [
        { id: '1'.padStart(24, '0'), playedAt: Date.now() - 30_000, savedAt: 0, repeats: 0 },
      ] }))
    }, memoryKey(null))
    await page.goto('/tracks')
    await page.getByRole('button', { name: 'Играть Track 1', exact: true }).tap()
    await page.getByRole('button', { name: 'Открыть полноэкранный плеер' }).tap()
    const audio = page.locator('audio')
    await expect(audio).toHaveJSProperty('paused', false)
    await audio.evaluate((element: HTMLAudioElement) => { element.playbackRate = 4 })
    const nest = page.locator('[data-nest-level]')
    await expect(nest).toHaveAttribute('data-nest-level', '1', { timeout: 12_000 })
    await page.getByRole('button', { name: 'Поздороваться с обитателем' }).tap()
    const fiber = page.locator('.parasite-fiber')
    const right = page.getByRole('button', { name: 'Вплести в правый угол' })
    await right.scrollIntoViewIfNeeded()
    const from = (await fiber.boundingBox())!
    const to = (await right.boundingBox())!
    const cdp = await context.newCDPSession(page)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x + from.width / 2, y: from.y + from.height / 2 }] })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: to.x + to.width / 2, y: to.y + to.height / 2 }] })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect(nest).toHaveAttribute('data-corner', 'right')
    await expect(right).toHaveCount(0)
  })
})
