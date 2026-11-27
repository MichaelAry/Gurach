import { expect, test } from '@playwright/test'

test.beforeEach(async ({ context }) => {
  await context.addCookies([{ name: 'NEXT_LOCALE', value: 'ru', domain: '127.0.0.1', path: '/' }])
})
test('logs in with returnTo, opens catalogue, displays identity and clears session on logout', async ({ page, context }) => {
  await page.goto('/login?returnTo=/tracks')
  await page.getByLabel('Имя пользователя').fill('fixture_user')
  await page.getByLabel('Пароль').fill('wrong password')
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'Неверное имя' })).toContainText('Неверное имя')
  await expect(page.getByLabel('Имя пользователя')).toHaveValue('fixture_user')
  await page.getByLabel('Пароль').fill('fixture password long')
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  await expect(page).toHaveURL(/\/tracks$/)
  await expect(page.getByRole('link', { name: 'Мой аккаунт' })).toHaveText('Пользователь теста')
  const cookie = (await context.cookies()).find((value) => value.name === 'gurach_session')
  expect(cookie?.httpOnly).toBe(true)
  await page.getByRole('button', { name: 'Выйти', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Войти', exact: true })).toBeVisible()
  expect((await context.cookies()).some((value) => value.name === 'gurach_session')).toBe(false)
})

test('rejects CSRF, discards unsafe return destinations and clears an invalid session', async ({ page, context }) => {
  const missing = await context.request.post('/api/auth/login', { data: { username: 'fixture_user', password: 'fixture password long' } })
  expect(missing.status()).toBe(403)
  const foreign = await context.request.post('/api/auth/logout', { headers: { origin: 'https://foreign.invalid', 'X-Gurach-Request': '1' } })
  expect(foreign.status()).toBe(403)
  await page.goto('/login?returnTo=%2F%2Fevil.invalid')
  await page.getByLabel('Имя пользователя').fill('fixture_user')
  await page.getByLabel('Пароль').fill('fixture password long')
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  await expect(page).toHaveURL(/\/$/)
  await context.addCookies([{ name: 'gurach_session', value: 'z'.repeat(43), domain: '127.0.0.1', path: '/', httpOnly: true }])
  await page.reload()
  await expect(page.getByRole('main').getByRole('link', { name: 'Войти', exact: true })).toBeVisible()
  expect((await context.request.post('/api/auth/logout', { headers: { origin: 'http://127.0.0.1:3200', 'X-Gurach-Request': '1' } })).status()).toBe(204)
  expect((await context.cookies()).some((cookie) => cookie.name === 'gurach_session')).toBe(false)
})

test('does not reuse the previous identity across logout and login', async ({ page }) => {
  for (const [username, displayName, previous] of [
    ['fixture_user', 'Пользователь теста', 'Другой пользователь'],
    ['fixture_other', 'Другой пользователь', 'Пользователь теста'],
  ]) {
    await page.goto('/login')
    await page.getByLabel('Имя пользователя').fill(username)
    await page.getByLabel('Пароль').fill('fixture password long')
    await page.getByRole('button', { name: 'Войти', exact: true }).click()
    await expect(page).toHaveURL(/\/$/)
    await expect(page.getByRole('link', { name: 'Мой аккаунт' })).toHaveText(displayName)
    const main = page.getByRole('main')
    await expect(main.getByRole('heading', { name: 'Музыка на сегодня', exact: true })).toBeVisible()
    await expect(main.getByText('Пока нечего продолжать. Выберите трек в каталоге.', { exact: true })).toBeVisible()
    const releases = main.locator('section').filter({ has: page.getByRole('heading', { name: 'Новые треки', exact: true }) })
    await expect(releases.getByRole('link', { name: 'Track 1', exact: true })).toBeVisible()
    await expect(main.getByRole('alert')).toHaveCount(0)
    const discovery = main.locator('section').filter({ has: page.getByRole('heading', { name: 'Для вас', exact: true }) })
    if (username === 'fixture_user') {
      await expect(discovery.getByRole('link', { name: 'Track 81', exact: true })).toBeVisible()
      await expect(releases.getByRole('link', { name: 'Track 81', exact: true })).toHaveCount(0)
    } else {
      await expect(discovery.getByText(/Пока недостаточно данных о ваших исполнителях/)).toBeVisible()
      await expect(discovery.getByRole('link', { name: 'Track 81', exact: true })).toHaveCount(0)
    }
    await expect(page.getByText(previous, { exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: 'Выйти', exact: true }).click()
    await expect(page.getByRole('link', { name: 'Войти', exact: true })).toBeVisible()
  }
})
