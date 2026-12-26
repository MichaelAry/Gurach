import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'

const trackPath = `/tracks/${(19).toString(16).padStart(24, '0')}`

async function logIn(page: Page, username: string) {
  await page.getByLabel('Имя пользователя').fill(username)
  await page.getByLabel('Пароль').fill('fixture password long')
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`${trackPath}$`))
}

test('files private testimony, exports the saved case without a cover, and removes the evidence', async ({ page, browser }, info) => {
  await page.goto(trackPath)
  const testimony = page.getByRole('region', { name: 'Личные показания' })
  await expect(page.getByRole('heading', { name: 'Track 19' })).toBeVisible()
  await expect(page.getByText('Winter archive', { exact: true })).toBeVisible()
  await expect(page.getByText('02.01.2026', { exact: true })).toBeVisible()
  await testimony.getByRole('link', { name: 'Войти' }).click()
  await logIn(page, 'fixture_user')

  const note = testimony.getByLabel('Заметка')
  const stamp = testimony.getByRole('button', { name: 'Повторно обнаружено' })
  const save = testimony.getByRole('button', { name: 'Сохранить дело' })
  const download = testimony.getByRole('button', { name: 'Скачать квитанцию (PNG)' })
  await note.fill('я'.repeat(601))
  await expect(note).toHaveAttribute('aria-invalid', 'true')
  await expect(save).toBeDisabled()
  const longNote = 'Напоминает несуществующее лето.\n' + 'я'.repeat(550)
  await note.fill(longNote)
  await note.focus()
  await page.keyboard.press('Tab')
  await expect(stamp).toBeFocused()
  await expect(stamp).toHaveCSS('outline-color', 'rgb(120, 57, 45)')
  await page.keyboard.press('Space')
  await expect(stamp).toHaveAttribute('aria-pressed', 'true')
  await expect(download).toBeDisabled()

  await page.route('**/music-findings/**', async route => {
    if (route.request().method() === 'PUT') await route.fulfill({ status: 503 })
    else await route.continue()
  })
  await save.click()
  await expect(testimony.getByRole('alert')).toContainText('Черновик остался')
  await page.unroute('**/music-findings/**')
  await testimony.getByRole('button', { name: 'Повторить сохранение' }).click()
  await expect(testimony.getByRole('status')).toHaveText('Дело сохранено.')
  await page.reload()
  await expect(note).toHaveValue(longNote)
  await expect(stamp).toHaveAttribute('aria-pressed', 'true')

  await expect(testimony).toHaveCSS('background-color', 'rgb(246, 234, 212)')
  await page.screenshot({ path: info.outputPath('archive-desktop.png'), fullPage: true })
  const fallback = page.waitForResponse(response => response.url().endsWith('/static/picture/missing-cover.png')
    && response.request().resourceType() === 'fetch')
  const pending = page.waitForEvent('download')
  await download.click()
  expect((await fallback).status()).toBe(404)
  const receipt = await pending
  expect(receipt.suggestedFilename()).toBe('gurach-BF-00000013.png')
  const png = await readFile(await receipt.path())
  expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  await receipt.saveAs(info.outputPath('receipt.png'))

  const other = await browser.newContext({ storageState: { cookies: [{
    name: 'NEXT_LOCALE', value: 'ru', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax',
  }], origins: [] } })
  try {
    const otherPage = await other.newPage()
    await otherPage.goto(`http://127.0.0.1:3200/login?returnTo=${trackPath}`)
    await logIn(otherPage, 'fixture_other')
    await expect(otherPage.getByLabel('Заметка')).toHaveValue('')
    await expect(otherPage.getByRole('button', { name: 'Повторно обнаружено' })).toHaveAttribute('aria-pressed', 'false')
  } finally {
    await other.close()
  }

  await page.emulateMedia({ reducedMotion: 'reduce' })
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 720 })
    await expect(note).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await page.screenshot({ path: info.outputPath('archive-mobile.png'), fullPage: true })
  await note.fill('Изменённое показание')
  await stamp.click()
  await save.click()
  await expect(testimony.getByRole('status')).toHaveText('Дело сохранено.')
  await page.reload()
  await expect(note).toHaveValue('Изменённое показание')
  await expect(stamp).toHaveAttribute('aria-pressed', 'false')
  await note.clear()
  await save.click()
  await expect(testimony.getByRole('status')).toHaveText('Дело сохранено.')
  await page.reload()
  await expect(note).toHaveValue('')
  await expect(download).toBeDisabled()
})
