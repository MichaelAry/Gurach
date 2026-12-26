import { expect, test } from '@playwright/test'

test.beforeEach(async ({ context }) => {
  await context.addCookies([{ name: 'NEXT_LOCALE', value: 'ru', domain: '127.0.0.1', path: '/' }])
})

test('an operator confirms track unpublishing from the interface with password and MFA', async ({ page }) => {
  await page.goto('/login?returnTo=/tracks/000000000000000000000001')
  await page.getByLabel('Имя пользователя').fill('fixture_mfa')
  await page.getByLabel('Пароль').fill('fixture password long')
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Двухфакторная проверка' })).toBeVisible()
  await page.getByLabel('Код подтверждения').fill('123456')
  await page.getByRole('button', { name: 'Подтвердить', exact: true }).click()
  await expect(page).toHaveURL('http://127.0.0.1:3200/tracks/000000000000000000000001')

  const moderation = page.getByRole('region', { name: 'Модерация' })
  await expect(moderation.getByRole('heading', { name: 'Модерация' })).toBeVisible()
  await moderation.getByLabel('Причина модерации').fill('Synthetic UI moderation check')
  await moderation.getByRole('button', { name: 'Снять трек с публикации' }).click()

  const dialog = page.getByRole('dialog', { name: 'Подтвердить снятие трека' })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('Пароль').fill('fixture password long')
  await dialog.getByLabel('Код подтверждения').fill('000000')
  await dialog.getByRole('button', { name: 'Подтвердить снятие' }).click()
  await expect(dialog.getByRole('alert')).toContainText('Не удалось подтвердить действие модерации')

  await dialog.getByLabel('Код подтверждения').fill('123456')
  await dialog.getByRole('button', { name: 'Подтвердить снятие' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(moderation.getByText('Трек снят с публикации. Он удалён из публичного каталога.')).toBeVisible()
})
