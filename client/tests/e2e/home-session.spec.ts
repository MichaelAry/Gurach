import { expect, test, type BrowserContext } from '@playwright/test'

function setFixtureAccount(context: BrowserContext, token: 'a' | 'b') {
  return context.addCookies([{
    name: 'gurach_session',
    value: token.repeat(43),
    domain: '127.0.0.1',
    path: '/',
    httpOnly: true,
  }])
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

test('renders releases from the server while session confirmation is pending', async ({ page, context }) => {
  await setFixtureAccount(context, 'a')
  const session = deferred()
  let sessionStarted = false
  const homeRequests: string[] = []
  await page.route('**/api/auth/me', async (route) => {
    sessionStarted = true
    await session.promise
    await route.continue()
  })
  page.on('request', (request) => {
    const { pathname } = new URL(request.url())
    if (pathname.startsWith('/api/home/')) homeRequests.push(pathname)
  })

  const document = await page.goto('/')
  await expect.poll(() => sessionStarted).toBe(true)
  const main = page.getByRole('main')
  const release = main.getByRole('link', { name: 'Track 1', exact: true })
  const discovery = main.getByRole('heading', { name: 'Для вас' })
  const activity = main.getByRole('heading', { name: 'От друзей' })
  await expect(release).toBeVisible()
  expect(await document?.text()).toMatch(/href="\/tracks\/000000000000000000000001"[^>]*>Track 1<\/a>/)
  await expect(discovery).toHaveCount(0)
  await expect(activity).toHaveCount(0)
  expect(homeRequests).toEqual([])

  session.resolve()
  await expect(discovery).toBeVisible()
  await expect(activity).toBeVisible()
  await expect(main.getByRole('link', { name: 'Track 81', exact: true })).toBeVisible()
  await expect(release).toBeVisible()
  expect(homeRequests).toContain('/api/home/discovery')
  expect(homeRequests).toContain('/api/home/activity')
  expect(homeRequests).not.toContain('/api/home/releases')
})

test('removes private home data during an account switch and ignores an old response', async ({ page, context }) => {
  await setFixtureAccount(context, 'a')
  const oldResponse = deferred()
  let delayActivity = false
  let oldStarted = false
  await page.route('**/api/home/activity', async (route) => {
    const firstAccount = (await route.request().headerValue('cookie'))?.includes('gurach_session=' + 'a'.repeat(43))
    if (!firstAccount) return route.continue()
    if (delayActivity) {
      oldStarted = true
      await oldResponse.promise
    }
    await route.fulfill({ json: { items: [{
      id: 'friend-activity',
      action: 'upload',
      at: '2026-11-20T12:00:00Z',
      user: { username: 'first_friend', displayName: 'First account friend' },
      track: { _id: '0'.repeat(23) + '9', name: 'Private activity track', artist: 'Artist 9', picture: null, audio: null, listens: 0, duration: 20 },
    }], nextCursor: null } })
  })

  await page.goto('/')
  const main = page.getByRole('main')
  const firstDiscovery = main.getByRole('link', { name: 'Track 81', exact: true })
  const firstActivity = main.getByRole('link', { name: 'First account friend', exact: true })
  await expect(firstDiscovery).toBeVisible()
  await expect(firstActivity).toBeVisible()

  delayActivity = true
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect.poll(() => oldStarted).toBe(true)
  await expect(firstActivity).toHaveCount(0)

  const session = deferred()
  await page.route('**/api/auth/me', async (route) => {
    await session.promise
    await route.continue()
  })
  await setFixtureAccount(context, 'b')
  const aborted = page.waitForEvent('requestfailed', (request) => request.url().endsWith('/api/home/activity'))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await aborted
  await expect(main.getByRole('heading', { name: 'Для вас' })).toHaveCount(0)
  await expect(main.getByRole('heading', { name: 'От друзей' })).toHaveCount(0)
  await expect(main.getByRole('link', { name: 'Track 1', exact: true })).toBeVisible()

  session.resolve()
  await expect(main.getByText(/Пока недостаточно данных о ваших исполнителях/)).toBeVisible()
  await expect(main.getByText('Пока нет новых событий.', { exact: false })).toBeVisible()
  oldResponse.resolve()
  await expect(firstDiscovery).toHaveCount(0)
  await expect(firstActivity).toHaveCount(0)

  for (const path of ['/api/home/discovery', '/api/home/activity']) {
    const response = await context.request.get(path)
    expect(response.ok()).toBe(true)
    expect(response.headers()['cache-control']).toBe('private, no-store')
  }
})

test('paginates the server-rendered list and retries the same cursor after an error', async ({ page }) => {
  const cursors: (string | null)[] = []
  await page.route('**/api/home/releases?*', async (route) => {
    cursors.push(new URL(route.request().url()).searchParams.get('cursor'))
    if (cursors.length === 1) await route.fulfill({ status: 503, json: {} })
    else await route.continue()
  })
  await page.goto('/')
  const releases = page.locator('main section').filter({
    has: page.getByRole('heading', { name: 'Новые треки', exact: true }),
  })
  await expect(releases.getByRole('link', { name: 'Track 20', exact: true })).toBeVisible()
  await releases.getByRole('button', { name: 'Показать ещё', exact: true }).click()
  await expect(releases.getByRole('alert')).toBeVisible()
  await expect(releases.getByRole('link', { name: 'Track 20', exact: true })).toHaveCount(1)
  await releases.getByRole('button', { name: 'Повторить', exact: true }).click()
  await expect(releases.getByRole('link', { name: 'Track 21', exact: true })).toBeVisible()
  await expect(releases.getByRole('link', { name: 'Track 20', exact: true })).toHaveCount(1)
  expect(cursors).toEqual([expect.any(String), expect.any(String)])
  expect(cursors[0]).toBe(cursors[1])
})
