import type { Page } from '@playwright/test'

export function trackActionsTrigger(page: Page, name: string) {
  return page.getByRole('button', { name: `Другие действия: ${name}`, exact: true })
}

export async function openTrackActions(page: Page, name: string) {
  await trackActionsTrigger(page, name).click()
  return page.getByRole('menu', { name: `Другие действия: ${name}` })
}

export async function addTrackToQueue(page: Page, name: string) {
  const menu = await openTrackActions(page, name)
  await menu.getByRole('menuitem', { name: 'Добавить в очередь', exact: true }).click()
}
