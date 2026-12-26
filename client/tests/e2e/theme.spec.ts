import { expect, test } from '@playwright/test'

const darkPage = 'rgb(30, 29, 26)'
const darkSurface = 'rgb(38, 37, 32)'
const lightPage = 'rgb(232, 231, 225)'

test('switches during playback and restores the dark theme on the server', async ({ page, browser, baseURL }) => {
  await page.goto('/tracks')
  await expect(page.locator('body')).toHaveCSS('background-color', lightPage)
  await page.getByRole('main').getByRole('button', { name: 'Играть Track 1', exact: true }).click()
  const audio = page.locator('audio')
  await expect.poll(() => audio.evaluate((node: HTMLAudioElement) => !node.paused)).toBe(true)
  await audio.evaluate(node => { node.dataset.themeTest = 'playing' })
  await page.getByRole('button', { name: 'Открыть полноэкранный плеер' }).click()
  const switcher = page.getByRole('button', { name: 'Включить тёмную тему' })
  await switcher.press('Enter')
  await expect(page.getByRole('button', { name: 'Включить светлую тему' })).toBeFocused()
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark')
  await expect(page.locator('.fullscreen-player')).toHaveCSS('background-color', darkPage)
  await expect(audio).toHaveAttribute('data-theme-test', 'playing')
  await expect.poll(() => audio.evaluate((node: HTMLAudioElement) => !node.paused)).toBe(true)

  await page.getByRole('button', { name: /Открыть очередь/ }).first().click()
  const queue = page.getByRole('region', { name: 'Очередь воспроизведения' })
  await expect(page.locator('.MuiDrawer-paper').filter({ has: queue })).toHaveCSS('background-color', darkSurface)
  await queue.getByRole('button', { name: 'Закрыть', exact: true }).click()
  await page.getByRole('link', { name: 'Свернуть плеер' }).click()
  await expect(page.getByRole('contentinfo')).toHaveCSS('background-color', darkSurface)

  const withoutJavaScript = await browser.newContext({
    baseURL,
    javaScriptEnabled: false,
    storageState: await page.context().storageState(),
  })
  try {
    const login = await withoutJavaScript.newPage()
    await login.goto('/login')
    await expect(login.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(login.locator('body')).toHaveCSS('background-color', darkPage)
  } finally {
    await withoutJavaScript.close()
  }
})

test('applies the dark palette to the mobile menu and a track page', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 })
  await page.goto('/tracks/000000000000000000000001')
  await page.getByRole('button', { name: 'Открыть меню' }).click()
  const menu = page.locator('#mobile-menu')
  await menu.getByRole('button', { name: 'Включить тёмную тему' }).click()
  await expect(page.locator('.MuiDrawer-paper').filter({ has: menu })).toHaveCSS('background-color', darkSurface)
  await menu.getByRole('button', { name: 'Закрыть меню' }).click()
  const heading = page.getByRole('heading', { name: 'Track 1', exact: true })
  await expect(heading).toHaveCSS('color', 'rgb(234, 230, 220)')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)

  await page.reload()
  await expect(page.locator('body')).toHaveCSS('background-color', darkPage)
  await page.getByRole('button', { name: 'Открыть меню' }).click()
  await menu.getByRole('button', { name: 'Включить светлую тему' }).click()
  await menu.getByRole('button', { name: 'Закрыть меню' }).click()
  await expect(heading).toHaveCSS('color', 'rgb(41, 42, 40)')
  await page.reload()
  await expect(page.locator('body')).toHaveCSS('background-color', lightPage)
})

test('applies the dark palette to the mobile menu and an archive track', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 })
  await page.goto('/tracks/000000000000000000000013')
  await page.getByRole('button', { name: 'Открыть меню' }).click()
  const menu = page.locator('#mobile-menu')
  await menu.getByRole('button', { name: 'Включить тёмную тему' }).click()
  await expect(page.locator('.MuiDrawer-paper').filter({ has: menu })).toHaveCSS('background-color', darkSurface)
  await menu.getByRole('button', { name: 'Закрыть меню' }).click()
  const testimony = page.getByRole('region', { name: 'Личные показания' })
  await expect(testimony).toHaveCSS('background-color', 'rgb(48, 40, 32)')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)

  await page.reload()
  await expect(page.locator('body')).toHaveCSS('background-color', darkPage)
  await page.getByRole('button', { name: 'Открыть меню' }).click()
  await menu.getByRole('button', { name: 'Включить светлую тему' }).click()
  await menu.getByRole('button', { name: 'Закрыть меню' }).click()
  await expect(testimony).toHaveCSS('background-color', 'rgb(246, 234, 212)')
  await page.reload()
  await expect(page.locator('body')).toHaveCSS('background-color', lightPage)
})
