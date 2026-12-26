import { expect, test } from '@playwright/test'

const actor = { username: 'cursor_friend', displayName: 'Cursor Friend' }
const activityEvent = {
  id: '000000000000000000000011',
  action: 'upload',
  at: '2026-11-20T12:00:00.000Z',
  user: actor,
  track: {
    _id: '000000000000000000000012',
    name: 'After hidden activity',
    artist: 'Artist',
    audio: null,
    picture: null,
    listens: 0,
    duration: 20,
  },
}
const notificationEvent = {
  id: '000000000000000000000021',
  kind: 'friend.accepted',
  actor: actor,
  createdAt: '2026-11-20T12:00:00.000Z',
  readAt: null,
  trackId: null,
  commentId: null,
  trackName: null,
}

test('follows nextCursor from empty activity and notification pages without auto-looping', async ({ page, context }) => {
  await context.addCookies([{
    name: 'gurach_session', value: 'a'.repeat(43), domain: '127.0.0.1', path: '/', httpOnly: true,
  }])
  await page.route('**/api/account/preferences', route => route.fulfill({ json: { preferredLocale: 'ru' } }))
  await page.route('**/api/notifications/unread-count', route => route.fulfill({ json: { count: 0 } }))

  const activityCursors: (string | null)[] = []
  await page.route(url => url.pathname === '/api/home/activity', async route => {
    const cursor = new URL(route.request().url()).searchParams.get('cursor')
    activityCursors.push(cursor)
    if (cursor === null) return route.fulfill({ json: { items: [], nextCursor: 'activity-empty-1' } })
    if (cursor === 'activity-empty-1') return route.fulfill({ json: { items: [], nextCursor: 'activity-empty-2' } })
    if (cursor === 'activity-empty-2') return route.fulfill({ json: { items: [activityEvent], nextCursor: null } })
    return route.fulfill({ status: 400, json: {} })
  })

  const notificationCursors: (string | null)[] = []
  await page.route(url => url.pathname === '/api/notifications', async route => {
    const cursor = new URL(route.request().url()).searchParams.get('cursor')
    notificationCursors.push(cursor)
    if (cursor === null) return route.fulfill({ json: { items: [], nextCursor: 'notifications-empty-1' } })
    if (cursor === 'notifications-empty-1') return route.fulfill({ json: { items: [], nextCursor: 'notifications-empty-2' } })
    if (cursor === 'notifications-empty-2') return route.fulfill({ json: { items: [notificationEvent], nextCursor: null } })
    return route.fulfill({ status: 400, json: {} })
  })

  await page.goto('/')
  const activity = page.locator('section').filter({
    has: page.getByRole('heading', { name: 'От друзей', exact: true }),
  })
  const activityMore = activity.getByRole('button', { name: 'Показать ещё', exact: true })
  await expect(activityMore).toBeEnabled()
  await expect(activity.getByText(/Пока нет новых событий\./)).toHaveCount(0)
  await page.waitForTimeout(150)
  expect(activityCursors.every((cursor) => cursor === null)).toBe(true)
  expect(activityCursors.length).toBeLessThanOrEqual(2)
  await activityMore.click()
  await expect.poll(() => activityCursors.filter((cursor) => cursor === 'activity-empty-1').length).toBe(1)
  await expect(activityMore).toBeEnabled()
  await expect(activity.getByText(/Пока нет новых событий\./)).toHaveCount(0)
  await page.waitForTimeout(150)
  expect(activityCursors.some((cursor) => cursor === 'activity-empty-2')).toBe(false)
  await activityMore.click()
  await expect(activity.getByRole('link', { name: 'Cursor Friend', exact: true })).toBeVisible()
  await expect(activityMore).toHaveCount(0)
  expect(activityCursors.filter((cursor) => cursor === 'activity-empty-2')).toHaveLength(1)

  await page.goto('/notifications')
  const notificationsMore = page.getByRole('button', { name: 'Загрузить ещё', exact: true })
  await expect(notificationsMore).toBeEnabled()
  await expect(page.getByText('Уведомлений пока нет.', { exact: true })).toHaveCount(0)
  await page.waitForTimeout(150)
  expect(notificationCursors.every((cursor) => cursor === null)).toBe(true)
  expect(notificationCursors.length).toBeLessThanOrEqual(2)
  await notificationsMore.click()
  await expect.poll(() => notificationCursors.filter((cursor) => cursor === 'notifications-empty-1').length).toBe(1)
  await expect(notificationsMore).toBeEnabled()
  await expect(page.getByText('Уведомлений пока нет.', { exact: true })).toHaveCount(0)
  await page.waitForTimeout(150)
  expect(notificationCursors.some((cursor) => cursor === 'notifications-empty-2')).toBe(false)
  await notificationsMore.click()
  await expect(page.getByRole('link', { name: 'Cursor Friend', exact: true })).toBeVisible()
  await expect(notificationsMore).toHaveCount(0)
  expect(notificationCursors.filter((cursor) => cursor === 'notifications-empty-2')).toHaveLength(1)
})
