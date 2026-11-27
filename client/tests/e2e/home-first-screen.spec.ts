import { expect, test, type Locator, type Page } from '@playwright/test'

async function expectAbovePlayer(page: Page, element: Locator) {
  await expect(element).toBeVisible()
  await expect.poll(async () => {
    const box = await element.boundingBox()
    const player = await page.getByRole('contentinfo').boundingBox()
    return Boolean(box && player && box.y >= 0 && box.y + box.height <= player.y)
  }).toBe(true)
}

for (const width of [320, 1440]) {
  test.describe(`home at ${width}px`, () => {
    test.use({ viewport: { width, height: width === 320 ? 740 : 900 } })

    test('keeps catalogue and new music in view for a guest', async ({ page }) => {
      await page.goto('/')
      const main = page.getByRole('main')
      const catalogue = main.getByRole('link', { name: 'Каталог', exact: true })
      const releases = main.locator('section').filter({
        has: page.getByRole('heading', { name: 'Новые треки', exact: true }),
      })
      await expectAbovePlayer(page, catalogue)
      await expect(catalogue).toHaveClass(/MuiButton-contained/)
      await expect(main.getByText('Слушайте музыку без аккаунта.', { exact: true })).toBeVisible()
      await expect(main.getByRole('link', { name: 'Загрузить трек', exact: true })).toHaveClass(/MuiButton-text/)
      await expectAbovePlayer(page, releases.getByRole('button', { name: 'Играть Track 1', exact: true }))
      await expect(main.getByRole('heading', { name: 'Продолжить прослушивание' })).toHaveCount(0)
      await catalogue.click()
      await expect(page).toHaveURL(/\/tracks$/)
    })

    test('puts the paused track and its resume control ahead of new music', async ({ page, context }) => {
      await context.addCookies([{ name: 'gurach_session', value: 'a'.repeat(43), domain: '127.0.0.1', path: '/', httpOnly: true }])
      await page.goto('/tracks')
      await page.getByRole('main').getByRole('button', { name: 'Играть Track 1', exact: true }).click()
      const audio = page.locator('audio')
      const paused = () => audio.evaluate((element: HTMLAudioElement) => element.paused)
      await expect.poll(paused).toBe(false)
      await page.getByRole('contentinfo').getByRole('button', { name: 'Пауза', exact: true }).click()
      await expect.poll(paused).toBe(true)

      await page.getByRole('link', { name: 'Gurach', exact: true }).click()
      const current = page.getByRole('region', { name: 'Продолжить прослушивание' })
      const resume = current.getByRole('button', { name: 'Продолжить', exact: true })
      await expectAbovePlayer(page, current.getByRole('link', { name: 'Track 1', exact: true }))
      await expectAbovePlayer(page, resume)
      await expect(resume).toHaveClass(/MuiButton-contained/)
      const releases = page.getByRole('heading', { name: 'Новые треки', exact: true })
      await expect(releases).toBeVisible()
      expect((await current.boundingBox())!.y).toBeLessThan((await releases.boundingBox())!.y)
      await resume.click()
      await expect.poll(paused).toBe(false)
      await expect(audio).toHaveAttribute('src', /track-1\.mp3$/)
    })
  })
}
