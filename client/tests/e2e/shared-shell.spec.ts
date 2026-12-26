import { expect, test, type BrowserContext } from '@playwright/test'

async function signInFixture(context: BrowserContext, baseURL: string | undefined, username: 'fixture_user' | 'fixture_other') {
  if (!baseURL) throw new Error('Playwright baseURL is required for fixture login')
  const response = await context.request.post('/api/auth/login', {
    headers: { origin: new URL(baseURL).origin, 'x-gurach-request': '1' },
    data: { username, password: 'fixture password long' },
  })
  await expect(response).toBeOK()
  const cookie = (await context.cookies(baseURL)).find(({ name }) => name === 'gurach_session')
  if (!cookie) throw new Error('Fixture login did not set a session cookie')
  return cookie
}

test('shares unread notification requests between layouts and refreshes when the tab becomes visible', async ({ page, context, baseURL }) => {
  await signInFixture(context, baseURL, 'fixture_user')
  await page.clock.install()
  let requests = 0
  let unread = 4
  await page.route('**/api/notifications/unread-count', async (route) => {
    requests++
    await route.fulfill({ json: { count: unread } })
  })
  await page.route('**/api/notifications', (route) => route.fulfill({ json: {
    items: [{ id: 'notice', kind: 'friend.accepted', actor: { username: 'listener', displayName: 'Listener' }, createdAt: '2026-11-17T12:00:00Z', readAt: null }],
    nextCursor: null,
  } }))
  await page.route('**/api/notifications/notice/read', async (route) => {
    unread--
    await route.fulfill({ json: {} })
  })

  await page.goto('/tracks')
  const count = page.getByRole('link', { name: 'Уведомления: 4', exact: true })
  await expect(count).toBeVisible()
  expect(requests).toBe(1)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(count).toBeVisible()
  await page.getByRole('button', { name: 'Открыть меню', exact: true }).click()
  await expect(count).toBeVisible()
  expect(requests).toBe(1)
  await page.getByRole('button', { name: 'Закрыть меню', exact: true }).click()

  await page.clock.fastForward(60_000)
  await expect.poll(() => requests).toBe(2)
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  unread = 8
  await page.clock.fastForward(120_000)
  expect(requests).toBe(2)
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'visibilityState')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  const refreshed = page.getByRole('link', { name: 'Уведомления: 8', exact: true })
  await expect(refreshed).toBeVisible()
  expect(requests).toBe(3)
  await refreshed.click()
  await page.getByRole('button', { name: 'Отметить прочитанным' }).click()
  await expect(page.getByRole('link', { name: 'Уведомления: 7', exact: true })).toBeVisible()
  expect(requests).toBe(4)
})

test('opens one queue from home and both player layouts and returns focus to its trigger', async ({ page }) => {
  await page.goto('/')
  const region = page.getByRole('region', { name: 'Очередь воспроизведения' })
  const anyPanel = page.locator('.MuiDrawer-paper section')
  const homeButton = page.getByRole('main').getByRole('button', { name: 'Очередь', exact: true })
  const footer = page.getByRole('contentinfo')
  const compactButton = footer.getByRole('button', { name: /Открыть очередь/ })
  await expect(anyPanel).toHaveCount(0)
  for (const button of [homeButton, compactButton]) {
    await button.press('Enter')
    await expect(region).toBeVisible()
    await expect(anyPanel).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(anyPanel).toHaveCount(0)
    await expect(button).toBeFocused()
  }

  await footer.getByRole('button', { name: 'Открыть полноэкранный плеер' }).click()
  await expect(page).toHaveURL(/\/player\?/)
  const controls = page.getByRole('main').getByRole('button', { name: /Открыть очередь/ })
  await expect(controls).toHaveCount(2)
  for (const button of [controls.first(), controls.last()]) {
    await button.press('Enter')
    await expect(region).toBeVisible()
    await expect(anyPanel).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(button).toBeFocused()
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await controls.first().click()
  await expect(region).toBeVisible()
  await expect(page.locator('.MuiDrawer-paper').filter({ has: region })).toHaveCSS('bottom', '0px')
  await page.goBack()
  await expect(page).toHaveURL(/\/$/)
  await expect(anyPanel).toHaveCount(0)
  await page.goForward()
  await expect(controls.first()).toBeVisible()
  await expect(anyPanel).toHaveCount(0)
})

test('discards a delayed unread response and clears the shared queue selection at account change', async ({ page, context, baseURL }) => {
  const secondAccount = await signInFixture(context, baseURL, 'fixture_other')
  const firstAccount = await signInFixture(context, baseURL, 'fixture_user')
  let releaseOld!: () => void
  const oldResponse = new Promise<void>((resolve) => { releaseOld = resolve })
  let oldStarted = false
  let oldSettled = false
  await page.route('**/api/notifications/unread-count', async (route) => {
    const fromFirstAccount = (await route.request().headerValue('cookie'))?.includes(`gurach_session=${firstAccount.value}`)
    if (fromFirstAccount) {
      oldStarted = true
      await oldResponse
    }
    await route.fulfill({ json: { count: fromFirstAccount ? 99 : 2 } })
    if (fromFirstAccount) oldSettled = true
  })

  await page.goto('/tracks')
  await expect.poll(() => oldStarted).toBe(true)
  const openQueue = page.getByRole('contentinfo').getByRole('button', { name: 'Открыть очередь, 3 из 100', exact: true })
  const drawer = page.getByRole('region', { name: 'Очередь воспроизведения' })
  await openQueue.click()
  const selectAll = drawer.getByRole('checkbox', { name: 'Выбрать все' })
  await selectAll.check()
  await expect(selectAll).toBeChecked()

  const aborted = page.waitForEvent('requestfailed', request => request.url().endsWith('/api/notifications/unread-count'))
  await context.addCookies([secondAccount])
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await aborted
  await expect(drawer).toBeHidden()
  await expect(page.getByRole('link', { name: 'Мой аккаунт' })).toHaveText('Другой пользователь')
  const count = page.getByRole('link', { name: 'Уведомления: 2', exact: true })
  await expect(count).toBeVisible()
  releaseOld()
  await expect.poll(() => oldSettled).toBe(true)
  await openQueue.click()
  await expect(selectAll).toBeEnabled()
  await expect(selectAll).not.toBeChecked()
  await drawer.getByRole('button', { name: 'Закрыть', exact: true }).click()
  await expect(count).toBeVisible()
  await expect(page.getByRole('link', { name: 'Уведомления: 99', exact: true })).toHaveCount(0)
})
