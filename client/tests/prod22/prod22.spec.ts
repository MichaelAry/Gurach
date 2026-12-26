import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import {
  accounts,
  allCatalogTracks,
  apiFetch,
  baseURL,
  browserHeaders,
  catalogPage,
  dbQuery,
  dirExists,
  fixture,
  localeCookie,
  openAs,
  openGuest,
  readFixture,
  runToken,
  stagingExists,
  staticFileExists,
  submitLoginThroughUi,
  uploadMultipart,
  waitForAcceptedUpload,
  waitUntil,
} from './helpers'
import { closeGuardedContext, guardApiRequest, guardBrowserContext, stopBrowserGuard } from './request-guard'
import { totpCode } from './mfa'

let uploadedTrackId = ''
let uploadedTrackName = ''
let uploadedOperationId = ''
let uploadedAudioUrl = ''
let uploadedPictureUrl = ''
let retryTrackId = ''

function artifactFile() {
  return path.join(process.env.PROD22_STATE_DIR!, 'prod22-artifacts.json')
}

function saveUploadArtifacts() {
  writeFileSync(artifactFile(), JSON.stringify({
    uploadedTrackId, uploadedTrackName, uploadedOperationId, uploadedAudioUrl, uploadedPictureUrl, retryTrackId,
  }), { mode: 0o600 })
}

function loadUploadArtifacts() {
  if (uploadedTrackId && retryTrackId) return
  if (!existsSync(artifactFile())) return
  const stored = JSON.parse(readFileSync(artifactFile(), 'utf8')) as Record<string, string>
  uploadedTrackId = stored.uploadedTrackId ?? ''
  uploadedTrackName = stored.uploadedTrackName ?? ''
  uploadedOperationId = stored.uploadedOperationId ?? ''
  uploadedAudioUrl = stored.uploadedAudioUrl ?? ''
  uploadedPictureUrl = stored.uploadedPictureUrl ?? ''
  retryTrackId = stored.retryTrackId ?? ''
}

test.beforeEach(async ({ context, page, request }) => {
  await guardBrowserContext(context)
  guardApiRequest(page.request)
  guardApiRequest(request)
  await context.addCookies([localeCookie()])
})

test.afterEach(async ({ context }) => {
  await stopBrowserGuard(context)
})

async function openTrackActions(page: Page, name: string) {
  const trigger = page.getByRole('button', { name: `Другие действия: ${name}`, exact: true })
  await trigger.click()
  const menu = page.getByRole('menu', { name: `Другие действия: ${name}` })
  await expect(menu).toBeVisible()
  return menu
}

async function postUploadAndGetJob(response: import('@playwright/test').Response) {
  if (response.status() !== 202) {
    const body = await response.text().catch(() => '')
    throw new Error(`Expected 202 upload acceptance, received ${response.status()} ${body.slice(0, 300)}`)
  }
  const job = await response.json() as { operationId: string; trackId: string; status: string }
  expect(job.operationId).toMatch(/^[a-f0-9-]{36}$/i)
  expect(job.trackId).toMatch(/^[a-f0-9]{24}$/i)
  return job
}

test('[PROD22-AUTH] signs in through HTTPS with a host-only production cookie and revokes the session on logout', async ({ page, context, request }) => {
  const user = accounts().auth
  await page.goto('/login?returnTo=/tracks')
  const loginResponse = await submitLoginThroughUi(page, context, user.username, process.env.PROD22_AUTH_PASSWORD!)
  expect(loginResponse.status()).toBe(200)
  await expect(page).toHaveURL(/\/tracks$/)
  await expect(page.getByRole('link', { name: 'Мой аккаунт' })).toHaveText(user.displayName)

  const originHost = new URL(baseURL).hostname
  const cookie = (await context.cookies(baseURL)).find((item) => item.name === '__Host-gurach_session')
  expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Lax', path: '/', domain: originHost })
  expect(cookie?.domain.startsWith('.')).toBe(false)
  expect(cookie?.expires).toBeGreaterThan(Date.now() / 1000)
  expect(await page.evaluate(() => document.cookie)).not.toContain('__Host-gurach_session')
  const oldToken = cookie!.value

  const me = await page.request.get('/api/auth/me')
  expect(me.status()).toBe(200)
  expect(me.headers()['cache-control']).toContain('no-store')
  expect((await me.json()).user).toMatchObject({ id: user.id, username: user.username, displayName: user.displayName })

  await page.getByRole('button', { name: 'Выйти', exact: true }).click()
  await expect(page).toHaveURL(/\/tracks$/)
  await expect(page.getByRole('link', { name: 'Войти', exact: true })).toBeVisible()
  expect((await context.cookies(baseURL)).some((item) => item.name === '__Host-gurach_session')).toBe(false)

  const stale = await request.get('/api/auth/me', { headers: { cookie: `__Host-gurach_session=${oldToken}` } })
  expect(stale.status()).toBe(401)
  expect(stale.headers()['cache-control']).toContain('no-store')
  const revoked = dbQuery<{ _id: string } | null>({
    op: 'findOne',
    collection: 'sessions',
    filter: { userId: { $oid: user.id }, revokedAt: { $type: 'date' } },
    projection: { _id: 1 },
  })
  expect(revoked?._id).toMatch(/^[a-f0-9]{24}$/)
})

test('[PROD22-MEDIA] serves a >100-track catalogue, real playback, Range/download and protected media over HTTPS', async ({ page, context }) => {
  const tracks = await allCatalogTracks(page.request)
  expect(tracks.length).toBeGreaterThan(100)
  const first = tracks[0]
  const last = tracks.at(-1)!
  expect(first.audio).toMatch(/\/static\/audio\/[a-zA-Z0-9._-]+$/)
  expect(first.picture).toMatch(/\/static\/picture\/[a-zA-Z0-9._-]+$/)

  await page.goto('/tracks')
  await expect(page.locator(`main a[href="/tracks/${first._id}"]`).first()).toBeVisible()
  const loadMore = page.getByRole('button', { name: 'Загрузить ещё', exact: true })
  const pageCount = Math.ceil(tracks.length / 20)
  for (let pageIndex = 1; pageIndex < pageCount; pageIndex += 1) {
    const nextBoundary = tracks[Math.min((pageIndex + 1) * 20 - 1, tracks.length - 1)]
    const loaded = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/tracks' && response.request().method() === 'GET')
    await loadMore.click()
    await loaded
    await expect(page.locator(`main a[href="/tracks/${nextBoundary._id}"]`).first()).toBeVisible()
  }
  await expect(page.locator(`main a[href="/tracks/${first._id}"]`).first()).toBeVisible()
  await expect(page.locator(`main a[href="/tracks/${last._id}"]`).first()).toBeVisible()
  expect(await page.locator('main a[href^="/tracks/"]').evaluateAll((nodes) => new Set(nodes.map((node) => node.getAttribute('href'))).size)).toBeGreaterThan(100)

  const pathAudio = new URL(first.audio!).pathname
  const audioFilename = path.posix.basename(pathAudio)
  const pictureFilename = path.posix.basename(new URL(first.picture!).pathname)
  expect(staticFileExists(`audio/${audioFilename}`)).toBe(true)
  expect(staticFileExists(`picture/${pictureFilename}`)).toBe(true)

  const ranged = await context.request.get(first.audio!, { headers: { Range: 'bytes=0-127' }, failOnStatusCode: false })
  expect(ranged.status()).toBe(206)
  expect(ranged.headers()['content-type']).toBe('audio/mpeg')
  expect(ranged.headers()['accept-ranges']).toBe('bytes')
  expect(ranged.headers()['cache-control']).toBe('private, no-store')
  const rangeMatch = /^bytes 0-127\/(\d+)$/.exec(ranged.headers()['content-range'] ?? '')
  expect(rangeMatch).not.toBeNull()
  const totalSize = Number(rangeMatch![1])
  expect((await ranged.body()).byteLength).toBe(128)

  const head = await context.request.fetch(first.audio!, { method: 'HEAD', failOnStatusCode: false })
  expect(head.status()).toBe(200)
  expect(Number(head.headers()['content-length'])).toBe(totalSize)
  expect(head.headers()['cache-control']).toBe('private, no-store')

  const full = await context.request.get(first.audio!, { failOnStatusCode: false })
  expect(full.status()).toBe(200)
  expect((await full.body()).byteLength).toBe(totalSize)

  const unsatisfied = await context.request.get(first.audio!, { headers: { Range: 'bytes=999999999-' }, failOnStatusCode: false })
  expect(unsatisfied.status()).toBe(416)
  expect(unsatisfied.headers()['content-range']).toBe(`bytes */${totalSize}`)

  const download = await context.request.get(`/api/tracks/${first._id}/download`, { failOnStatusCode: false })
  expect(download.status()).toBe(200)
  expect(download.headers()['content-disposition']).toMatch(/^attachment/i)
  expect(download.headers()['content-type']).toBe('application/octet-stream')
  expect((await download.body()).byteLength).toBe(totalSize)

  const picture = await context.request.get(first.picture!, { failOnStatusCode: false })
  expect(picture.status()).toBe(200)
  expect(picture.headers()['content-type']).toBe('image/png')
  expect(picture.headers()['cache-control']).toBe('private, no-store')
  const thumbnail = await context.request.get(`${first.picture!}?size=96`, { failOnStatusCode: false })
  expect(thumbnail.status()).toBe(200)
  expect(thumbnail.headers()['content-type']).toBe('image/webp')

  const missingMedia = await context.request.get(`${new URL(baseURL).origin}/static/audio/not-a-real-media.mp3`, { failOnStatusCode: false })
  expect(missingMedia.status()).toBe(404)

  const before = dbQuery<{ listens: number } | null>({
    op: 'findOne', collection: 'tracks', filter: { _id: { $oid: first._id } }, projection: { listens: 1 },
  })
  const initialListens = before?.listens ?? 0
  const listenRequest = page.waitForResponse((response) =>
    new URL(response.url()).pathname === `/api/tracks/${first._id}/listen` && response.request().method() === 'POST',
  { timeout: 25_000 })
  await page.getByRole('main').getByRole('button', { name: `Играть ${first.name}`, exact: true }).click()
  const audio = page.locator('audio')
  await expect.poll(() => audio.evaluate((node: HTMLAudioElement) => node.readyState >= 2 && !node.paused)).toBe(true)
  await expect.poll(() => audio.evaluate((node: HTMLAudioElement) => node.currentTime), { timeout: 10_000 }).toBeGreaterThan(0.2)
  await audio.evaluate((node: HTMLAudioElement) => { node.currentTime = 4 })
  await expect.poll(() => audio.evaluate((node: HTMLAudioElement) => node.currentTime), { timeout: 10_000 }).toBeGreaterThanOrEqual(4)
  await expect.poll(() => audio.evaluate((node: HTMLAudioElement) => !node.paused)).toBe(true)
  await audio.evaluate((node: HTMLAudioElement) => { node.playbackRate = 16 })
  const listenResponse = await listenRequest
  expect([200, 201]).toContain(listenResponse.status())
  const listenBody = await listenResponse.json() as { listens: number }
  expect(listenBody.listens).toBeGreaterThan(initialListens)
  const after = dbQuery<{ listens: number } | null>({
    op: 'findOne', collection: 'tracks', filter: { _id: { $oid: first._id } }, projection: { listens: 1 },
  })
  expect(after?.listens).toBe(listenBody.listens)
  await audio.evaluate((node: HTMLAudioElement) => node.pause())
})

test('[PROD22-UPLOAD] resumes a background upload without resending after leaving, rejects a duplicate with cleanup and publishes a retry', async ({ browser }) => {
  const { context, page } = await openAs(browser, 'user1')
  const user = accounts().user1
  try {
    uploadedTrackName = `Prod22 Primary ${runToken}`
    await page.goto('/upload')
    await expect(page.getByLabel('Аудиофайл')).toBeVisible()
    const metadataToggle = page.getByRole('checkbox', { name: 'Подобрать метаданные' })
    if (await metadataToggle.isChecked()) await metadataToggle.uncheck()
    await page.getByLabel('Аудиофайл').setInputFiles(fixture('upload-a.mp3'))
    await page.getByLabel('Обложка').setInputFiles(fixture('cover.png'))
    await page.getByLabel('Название трека').fill(uploadedTrackName)
    await page.getByLabel('Исполнитель', { exact: true }).fill('Prod22 Synthetic Artist')
    await page.getByLabel('Текст песни').fill('Synthetic lyrics for PROD-22 primary upload')

    let uploadPosts = 0
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/tracks') uploadPosts += 1
    })
    const accepted = page.waitForResponse((response) => response.url().endsWith('/api/tracks') && response.request().method() === 'POST')
    await page.getByRole('button', { name: 'Загрузить трек', exact: true }).click()
    const job = await postUploadAndGetJob(await accepted)
    uploadedTrackId = job.trackId
    uploadedOperationId = job.operationId
    const storageKey = `gurach-upload:${user.id}`
    await expect.poll(() => page.evaluate((key) => sessionStorage.getItem(key), storageKey)).toBe(job.operationId)

    // Leave while the accepted job is still being processed, then return.
    await page.goto('/tracks')
    await page.waitForTimeout(200)
    expect(uploadPosts).toBe(1)
    await page.goto('/upload')
    await expect(page).toHaveURL(new RegExp(`/tracks/${job.trackId}$`), { timeout: 45_000 })
    await expect(page.getByRole('heading', { name: uploadedTrackName, exact: true })).toBeVisible()
    expect(uploadPosts).toBe(1)
    expect(await page.evaluate((key) => sessionStorage.getItem(key), storageKey)).toBeNull()

    const track = dbQuery<Record<string, unknown>>({
      op: 'findOne', collection: 'tracks', filter: { _id: { $oid: job.trackId } },
    })
    expect(track).toMatchObject({
      name: uploadedTrackName, artist: 'Prod22 Synthetic Artist', lifecycle: 'active', ownerId: user.id,
      text: 'Synthetic lyrics for PROD-22 primary upload',
    })
    expect(track.audio).toMatch(/^[a-f0-9-]{36}\.mp3$/)
    expect(track.picture).toMatch(/^[a-f0-9-]{36}\.png$/)
    uploadedAudioUrl = `${new URL(baseURL).origin}/static/audio/${String(track.audio)}`
    uploadedPictureUrl = `${new URL(baseURL).origin}/static/picture/${String(track.picture)}`
    saveUploadArtifacts()
    const operation = dbQuery<Record<string, unknown>>({
      op: 'findOne', collection: 'mediaoperations', filter: { operationId: job.operationId },
    })
    expect(operation).toMatchObject({ kind: 'upload', state: 'done', result: 'published', trackId: job.trackId })
    expect(staticFileExists(`audio/${String(track.audio)}`)).toBe(true)
    expect(staticFileExists(`picture/${String(track.picture)}`)).toBe(true)
    expect(stagingExists(job.operationId, 'audio.upload')).toBe(true)
    expect(stagingExists(job.operationId, 'picture.upload')).toBe(true)
    const account = dbQuery<{ quotaEntries: Array<{ operationId: string; state: string; bytes: number }> } | null>({
      op: 'findOne', collection: 'users', filter: { _id: { $oid: user.id } }, projection: { quotaEntries: 1 },
    })
    const committed = account?.quotaEntries.find((entry) => entry.operationId === job.operationId)
    expect(committed?.state).toBe('committed')
    expect(committed?.bytes).toBeGreaterThan(0)
    await waitUntil('activated cache event delivery', () => {
      const event = dbQuery<{ state: string } | null>({
        op: 'findOne', collection: 'cacheevents', filter: { eventId: `${job.operationId}:activated` }, projection: { state: 1 },
      })
      return event?.state === 'delivered'
    }, 25_000)

    // A different title with the same audio bytes must fail asynchronously,
    // release the quota reservation and remove its staged files.
    await page.goto('/upload')
    const duplicateToggle = page.getByRole('checkbox', { name: 'Подобрать метаданные' })
    if (await duplicateToggle.isChecked()) await duplicateToggle.uncheck()
    await page.getByLabel('Аудиофайл').setInputFiles(fixture('upload-a.mp3'))
    await page.getByLabel('Обложка').setInputFiles(fixture('cover.png'))
    await page.getByLabel('Название трека').fill(`Prod22 Duplicate ${runToken}`)
    await page.getByLabel('Исполнитель', { exact: true }).fill('Prod22 Synthetic Artist')
    const duplicateAccepted = page.waitForResponse((response) => response.url().endsWith('/api/tracks') && response.request().method() === 'POST')
    await page.getByRole('button', { name: 'Загрузить трек', exact: true }).click()
    const duplicateJob = await postUploadAndGetJob(await duplicateAccepted)
    const duplicateResult = await waitForAcceptedUpload(context.request, duplicateJob.operationId)
    expect(duplicateResult.data.status).toBe('failed')
    expect(duplicateResult.data.errorCode).toBe('TRACK_DUPLICATE')
    expect(duplicateResult.data.existingTrackId).toBe(uploadedTrackId)
    await expect(page.getByRole('alert').filter({ hasText: 'побайтово совпадает' })).toBeVisible({ timeout: 30_000 })
    await expect(page.getByRole('link', { name: 'Открыть существующий трек', exact: true })).toHaveAttribute('href', `/tracks/${uploadedTrackId}`)
    await waitUntil('duplicate upload staging cleanup', () => {
      const operation = dbQuery<Record<string, unknown> | null>({
        op: 'findOne', collection: 'mediaoperations', filter: { operationId: duplicateJob.operationId },
      })
      return operation?.state === 'done' && !dirExists(path.posix.join(process.env.PROD22_STAGING_DIR!, duplicateJob.operationId))
    }, 30_000)
    const duplicateOperation = dbQuery<Record<string, unknown>>({
      op: 'findOne', collection: 'mediaoperations', filter: { operationId: duplicateJob.operationId },
    })
    expect(duplicateOperation).toMatchObject({ result: 'failed', state: 'done', lastErrorCode: 'TRACK_DUPLICATE' })
    const afterDuplicate = dbQuery<{ quotaEntries: Array<{ operationId: string }> } | null>({
      op: 'findOne', collection: 'users', filter: { _id: { $oid: user.id } }, projection: { quotaEntries: 1 },
    })
    expect(afterDuplicate?.quotaEntries.some((entry) => entry.operationId === duplicateJob.operationId)).toBe(false)

    // Reuse the retained form after the failed job with distinct media.
    const retryName = `Prod22 Retry ${runToken}`
    await expect(page.getByLabel('Название трека')).toBeVisible()
    await page.getByLabel('Аудиофайл').setInputFiles(fixture('upload-b.mp3'))
    await page.getByLabel('Обложка').setInputFiles(fixture('cover-b.png'))
    await page.getByLabel('Название трека').fill(retryName)
    const retryResponse = page.waitForResponse((response) => response.url().endsWith('/api/tracks') && response.request().method() === 'POST')
    await page.getByRole('button', { name: 'Загрузить трек', exact: true }).click()
    const retryJob = await postUploadAndGetJob(await retryResponse)
    await expect(page).toHaveURL(new RegExp(`/tracks/${retryJob.trackId}$`), { timeout: 45_000 })
    await expect(page.getByRole('heading', { name: retryName, exact: true })).toBeVisible()
    const retryTrack = dbQuery<Record<string, unknown>>({
      op: 'findOne', collection: 'tracks', filter: { _id: { $oid: retryJob.trackId } },
    })
    expect(retryTrack).toMatchObject({ name: retryName, lifecycle: 'active', ownerId: user.id })
    retryTrackId = retryJob.trackId
    saveUploadArtifacts()
    const retryOperation = dbQuery<Record<string, unknown>>({
      op: 'findOne', collection: 'mediaoperations', filter: { operationId: retryJob.operationId },
    })
    expect(retryOperation).toMatchObject({ state: 'done', result: 'published' })
  } finally {
    await closeGuardedContext(context)
  }
})

test('[PROD22-COMMENTS][PROD22-NOTIFICATIONS] posts and removes a comment, creates a notification and marks it read', async ({ browser }) => {
  loadUploadArtifacts()
  expect(uploadedTrackId).toMatch(/^[a-f0-9]{24}$/)
  const user1 = accounts().user1
  const user2 = accounts().user2
  const commentText = `Prod22 synthetic comment ${runToken}`
  const user2Session = await openAs(browser, 'user2')
  const user1Session = await openAs(browser, 'user1')
  try {
    await user2Session.page.goto(`/tracks/${uploadedTrackId}`)
    await expect(user2Session.page.getByRole('heading', { name: uploadedTrackName, exact: true })).toBeVisible()
    const comments = user2Session.page.getByRole('region', { name: 'Комментарии' })
    await comments.getByLabel('Комментарий').fill(commentText)
    await comments.getByLabel('Оценка (необязательно)').click()
    await user2Session.page.getByRole('option', { name: '9/10', exact: true }).click()
    const createdResponse = user2Session.page.waitForResponse((response) =>
      new URL(response.url()).pathname === `/api/tracks/${uploadedTrackId}/comments` && response.request().method() === 'POST',
    )
    await comments.getByRole('button', { name: 'Отправить комментарий', exact: true }).click()
    const created = await createdResponse
    expect(created.status()).toBe(201)
    const comment = await created.json() as { _id: string; text: string; rating: number }
    expect(comment.text).toBe(commentText)
    await expect(comments.getByText(commentText, { exact: true })).toBeVisible()
    await user2Session.page.reload()
    await expect(user2Session.page.getByRole('region', { name: 'Комментарии' }).getByText(commentText, { exact: true })).toBeVisible()

    const storedComment = dbQuery<Record<string, unknown> | null>({
      op: 'findOne', collection: 'comments', filter: { _id: { $oid: comment._id } },
    })
    expect(storedComment).toMatchObject({
      text: commentText, rating: 9, authorId: user2.id, track_id: uploadedTrackId,
    })
    const notification = dbQuery<Record<string, unknown> | null>({
      op: 'findOne', collection: 'notifications', filter: { eventKey: `track.commented:${comment._id}` },
    })
    expect(notification).toMatchObject({
      kind: 'track.commented', recipientId: user1.id, actorId: user2.id, trackId: uploadedTrackId, commentId: comment._id,
    })

    const countBeforeResponse = await user1Session.context.request.get('/api/notifications/unread-count')
    expect(countBeforeResponse.ok()).toBe(true)
    const countBefore = (await countBeforeResponse.json() as { count: number }).count
    await user1Session.page.goto('/notifications')
    const noticeRow = user1Session.page.locator('div.MuiPaper-root').filter({ hasText: /комментирует ваш трек/ })
    await expect(noticeRow).toBeVisible()
    await expect(noticeRow).toContainText(user2.displayName)
    const readResponse = user1Session.page.waitForResponse((response) =>
      new URL(response.url()).pathname.endsWith(`/api/notifications/${String(notification!._id)}/read`) && response.request().method() === 'PUT',
    )
    await noticeRow.getByRole('button', { name: 'Отметить прочитанным', exact: true }).click()
    expect((await readResponse).status()).toBe(204)
    const countAfterResponse = await user1Session.context.request.get('/api/notifications/unread-count')
    const countAfter = (await countAfterResponse.json() as { count: number }).count
    expect(countAfter).toBe(countBefore - 1)
    const readNotification = dbQuery<Record<string, unknown> | null>({
      op: 'findOne', collection: 'notifications', filter: { eventKey: `track.commented:${comment._id}` },
    })
    expect(readNotification?.readAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)

    // Removing the comment must also hide its notification from the inbox.
    await user2Session.page.reload()
    const commentsAgain = user2Session.page.getByRole('region', { name: 'Комментарии' })
    const commentCard = commentsAgain.locator(`#comment-${comment._id}`)
    await expect(commentCard).toBeVisible()
    const deleteResponse = user2Session.page.waitForResponse((response) =>
      new URL(response.url()).pathname === `/api/comments/${comment._id}` && response.request().method() === 'DELETE',
    )
    await commentCard.getByRole('button', { name: 'Удалить комментарий', exact: true }).click()
    expect((await deleteResponse).status()).toBe(200)
    await expect(commentsAgain.getByText(commentText, { exact: true })).toHaveCount(0)
    expect(dbQuery({ op: 'findOne', collection: 'comments', filter: { _id: { $oid: comment._id } } })).toBeNull()
    const inbox = await (await user1Session.context.request.get('/api/notifications')).json() as { items: Array<{ commentId?: string | null }> }
    expect(inbox.items.some((item) => item.commentId === comment._id)).toBe(false)
  } finally {
    await closeGuardedContext(user1Session.context)
    await closeGuardedContext(user2Session.context)
  }
})

test('[PROD22-FAVORITES][PROD22-CASE] persists private favorites, a personal case note and its receipt', async ({ browser }) => {
  loadUploadArtifacts()
  const user1 = accounts().user1
  const user2 = accounts().user2
  const preview = await openAs(browser, 'user1')
  let tracks: Array<{ _id: string; name: string }> = []
  try {
    const response = await preview.context.request.get('/api/tracks?count=2')
    expect(response.ok()).toBe(true)
    tracks = (await response.json() as { items: Array<{ _id: string; name: string }> }).items
  } finally {
    await closeGuardedContext(preview.context)
  }
  const favorite = tracks[1]
  const caseTrack = tracks[0]
  const session = await openAs(browser, 'user1')
  const other = await openAs(browser, 'user2')
  try {
    await session.page.goto('/tracks')
    await expect(session.page.getByRole('link', { name: 'Мой аккаунт' })).toHaveText(user1.displayName)
    const menu = await openTrackActions(session.page, favorite.name)
    await menu.getByRole('menuitem', { name: 'Добавить в избранное', exact: true }).click()
    await expect(menu).toBeHidden()
    const favorites = await (await session.context.request.get('/api/account/favorites')).json() as { items: Array<{ _id: string }> }
    expect(favorites.items.some((item) => item._id === favorite._id)).toBe(true)
    await session.page.goto('/favorites')
    await expect(session.page.locator(`main a[href="/tracks/${favorite._id}"]`).first()).toBeVisible()
    await session.page.reload()
    await expect(session.page.locator(`main a[href="/tracks/${favorite._id}"]`).first()).toBeVisible()
    const favoriteRow = dbQuery<Record<string, unknown> | null>({
      op: 'findOne', collection: 'accountfavorites', filter: { userId: { $oid: user1.id }, trackId: { $oid: favorite._id } },
    })
    expect(favoriteRow).not.toBeNull()
    const otherFavorites = await (await other.context.request.get('/api/account/favorite-ids')).json() as string[]
    expect(otherFavorites).not.toContain(favorite._id)

    const note = `Synthetic archive note ${runToken}`
    await session.page.goto(`/tracks/${caseTrack._id}`)
    const testimony = session.page.getByRole('region', { name: 'Личные показания' })
    await testimony.getByLabel('Заметка').fill(note)
    await testimony.getByRole('button', { name: 'Повторно обнаружено', exact: true }).click()
    await testimony.getByRole('button', { name: 'Сохранить дело', exact: true }).click()
    await expect(testimony.getByRole('status')).toHaveText('Дело сохранено.')
    await session.page.reload()
    const testimonyAgain = session.page.getByRole('region', { name: 'Личные показания' })
    await expect(testimonyAgain.getByLabel('Заметка')).toHaveValue(note)
    await expect(testimonyAgain.getByRole('button', { name: 'Повторно обнаружено', exact: true })).toHaveAttribute('aria-pressed', 'true')
    const storedCase = dbQuery<Record<string, unknown> | null>({
      op: 'findOne', collection: 'musicfindingentries', filter: { _id: `${user1.id}:${caseTrack._id}` },
    })
    expect(typeof storedCase?.note).toBe('string')
    expect(String(storedCase?.note).startsWith('enc:')).toBe(true)
    expect(String(storedCase?.note)).not.toContain(note)
    expect(storedCase?.stamps).toContain('rediscovered')
    const ownCase = await session.context.request.get(`/api/account/music-findings/${user1.id}/${caseTrack._id}`)
    expect(ownCase.status()).toBe(200)
    expect(await ownCase.json()).toMatchObject({ note, stamps: ['rediscovered'] })
    const otherCase = await other.context.request.get(`/api/account/music-findings/${user2.id}/${caseTrack._id}`)
    expect(otherCase.status()).toBe(200)
    expect(await otherCase.json()).toEqual({ note: '', stamps: [] })

    const downloadPromise = session.page.waitForEvent('download', { timeout: 20_000 })
    await testimonyAgain.getByRole('button', { name: 'Скачать квитанцию (PNG)', exact: true }).click()
    const download = await downloadPromise
    expect(download.suggestedFilename()).toMatch(/^gurach-BF-[a-f0-9]+\.png$/i)
    const receiptPath = await download.path()
    expect(receiptPath).not.toBeNull()
    const bytes = await readFile(receiptPath!)
    expect(bytes.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))

    await session.page.goto('/account')
    await expect(session.page.getByRole('heading', { name: user1.displayName })).toBeVisible()
    await expect(session.page.getByRole('main').getByText('@' + user1.username, { exact: true })).toBeVisible()
    await expect(session.page.getByRole('main').getByRole('region', { name: 'Мои загрузки' })).toContainText(uploadedTrackName)
    const stats = await (await session.context.request.get('/api/account/statistics')).json() as { uploadedTracks: number; favoriteTracks?: number; comments: number }
    expect(stats.uploadedTracks).toBeGreaterThanOrEqual(2)
    expect(typeof stats.comments).toBe('number')
  } finally {
    await closeGuardedContext(other.context)
    await closeGuardedContext(session.context)
  }
})

test('[PROD22-QUEUE] keeps duplicate occurrences, rejects stale revisions and synchronizes two tabs', async ({ browser }) => {
  const { context, page } = await openAs(browser, 'worker1')
  try {
    const queueResponse = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/queue' && response.request().method() === 'GET')
    await page.goto('/tracks')
    await queueResponse
    const track = (await catalogPage(context.request, 1)).items[0]
    for (let copy = 0; copy < 2; copy += 1) {
      const menu = await openTrackActions(page, track.name)
      const item = menu.getByRole('menuitem', { name: 'Добавить в очередь', exact: true })
      await expect(item).toBeEnabled()
      const request = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/queue' && response.request().method() === 'PUT')
      await item.click()
      expect((await request).status()).toBe(200)
      await expect(menu).toBeHidden()
    }
    await page.reload()
    const reloadedQueue = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/queue' && response.request().method() === 'GET')
    await reloadedQueue
    const queue = await (await context.request.get('/api/queue')).json() as {
      revision: number
      entries: Array<{ entryId: string; trackId: string; source: string; display: { name: string; artist: string | null } }>
    }
    const duplicates = queue.entries.filter((entry) => entry.trackId === track._id && entry.source === 'manual')
    expect(duplicates).toHaveLength(2)
    expect(new Set(duplicates.map((entry) => entry.entryId)).size).toBe(2)
    const total = queue.entries.length
    const storedQueue = dbQuery<{ revision: number; entries: Array<{ entryId: string; trackId: string }> } | null>({
      op: 'findOne', collection: 'queues', filter: { userId: { $oid: accounts().worker1.id } }, projection: { revision: 1, entries: 1 },
    })
    expect(storedQueue?.entries).toHaveLength(total)
    expect(storedQueue?.entries.filter((entry) => entry.trackId === track._id)).toHaveLength(queue.entries.filter((entry) => entry.trackId === track._id).length)

    const second = await context.newPage()
    const secondQueueLoad = second.waitForResponse((response) => new URL(response.url()).pathname === '/api/queue' && response.request().method() === 'GET')
    await second.goto('/tracks')
    await secondQueueLoad
    const footerA = page.getByRole('contentinfo')
    const footerB = second.getByRole('contentinfo')
    const openA = footerA.getByRole('button', { name: `Открыть очередь, ${total} из 100`, exact: true })
    const openB = footerB.getByRole('button', { name: `Открыть очередь, ${total} из 100`, exact: true })
    await expect(openA).toBeVisible()
    await expect(openB).toBeVisible()
    await openA.click()
    await openB.click()
    const queueA = page.getByRole('region', { name: 'Очередь воспроизведения' })
    const queueB = second.getByRole('region', { name: 'Очередь воспроизведения' })
    await expect(queueA.getByText(`${total} / 100 треков`, { exact: true })).toBeVisible()
    await expect(queueB.getByText(`${total} / 100 треков`, { exact: true })).toBeVisible()
    await expect(queueA.getByRole('listitem')).toHaveCount(total)
    await expect(queueB.getByRole('listitem')).toHaveCount(total)

    const remove = queueA.getByRole('button', { name: new RegExp(`^Убрать: \\d+\\. ${track.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) }).last()
    const removeRequest = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/queue' && response.request().method() === 'PUT')
    await remove.click()
    expect((await removeRequest).status()).toBe(200)
    await expect(queueA.getByText(`${total - 1} / 100 треков`, { exact: true })).toBeVisible()
    await expect(queueB.getByText(`${total - 1} / 100 треков`, { exact: true })).toBeVisible()
    await expect(queueB.getByRole('listitem')).toHaveCount(total - 1)

    const latest = await (await context.request.get('/api/queue')).json() as {
      revision: number
      entries: Array<{ entryId: string; trackId: string; source?: string }>
    }
    expect(latest.entries).toHaveLength(total - 1)
    const stale = await apiFetch(context.request, 'PUT', '/api/queue', {
      expectedRevision: latest.revision - 1,
      mutationId: randomUUID(),
      entries: latest.entries.map(({ entryId, trackId, source }) => ({ entryId, trackId, source })),
    })
    expect(stale.status()).toBe(409)
    expect((await stale.json()).error.code).toBe('QUEUE_CONFLICT')
    const unchanged = await (await context.request.get('/api/queue')).json() as { revision: number; entries: unknown[] }
    expect(unchanged.revision).toBe(latest.revision)
    expect(unchanged.entries).toHaveLength(total - 1)
    await second.close()
  } finally {
    await closeGuardedContext(context)
  }
})

test('[PROD22-PLAYLIST] shares a private playlist by random link, serves it read-only and revokes the old link', async ({ browser }) => {
  const session = await openAs(browser, 'worker2')
  const other = await openAs(browser, 'worker3')
  const guest = await openGuest(browser)
  try {
    const tracks = (await catalogPage(session.context.request, 2)).items
    const playlistName = `Prod22 Playlist ${runToken}`
    const createdResponse = await apiFetch(session.context.request, 'POST', '/api/playlists', {
      name: playlistName, trackIds: [tracks[0]._id, tracks[1]._id],
    })
    expect(createdResponse.status()).toBe(201)
    const playlist = await createdResponse.json() as { id: string; revision: number; visibility: string }
    expect(playlist).toMatchObject({ visibility: 'private' })
    expect(Number.isSafeInteger(playlist.revision)).toBe(true)
    const privateRead = await other.context.request.get(`/api/playlists/${playlist.id}`)
    expect(privateRead.status()).toBe(404)

    await session.page.goto('/playlists')
    await session.page.getByRole('button', { name: playlistName, exact: true }).click()
    const shareResponse = session.page.waitForResponse((response) =>
      new URL(response.url()).pathname === `/api/playlists/${playlist.id}/sharing` && response.request().method() === 'PUT',
    )
    await session.page.getByRole('button', { name: 'Создать / обновить ссылку', exact: true }).click()
    const share = await shareResponse
    expect(share.status()).toBe(200)
    const shared = await share.json() as { token: string; revision: number }
    expect(shared.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    await expect(session.page.getByRole('main').getByText('Ссылка на плейлист создана.', { exact: true })).toBeVisible()
    await expect(session.page.getByLabel('Ссылка для чтения')).toHaveValue(`${baseURL.replace(/\/$/, '')}/playlists/shared/${shared.token}`)
    const storedPlaylist = dbQuery<Record<string, unknown> | null>({
      op: 'findOne', collection: 'playlists', filter: { _id: { $oid: playlist.id } },
    })
    expect(storedPlaylist).toMatchObject({ visibility: 'link', tokenHash: createHash('sha256').update(shared.token).digest('hex') })
    expect(JSON.stringify(storedPlaylist)).not.toContain(shared.token)

    await guest.page.goto(`/playlists/shared/${shared.token}`)
    await expect(guest.page.getByRole('heading', { name: playlistName, exact: true })).toBeVisible()
    const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    await expect(guest.page.getByText(new RegExp(escape(tracks[0].name))).first()).toBeVisible()
    await expect(guest.page.getByText(new RegExp(escape(tracks[1].name))).first()).toBeVisible()
    await expect(guest.page.getByRole('button', { name: 'Сохранить название и порядок', exact: true })).toHaveCount(0)
    const sharedApi = await guest.context.request.get(`/api/playlists/shared/${shared.token}`)
    expect(sharedApi.status()).toBe(200)
    expect(sharedApi.headers()['cache-control']).toContain('no-store')
    expect(sharedApi.headers()['referrer-policy']).toBe('no-referrer')
    expect((await sharedApi.json()).name).toBe(playlistName)

    const revokeResponse = session.page.waitForResponse((response) =>
      new URL(response.url()).pathname === `/api/playlists/${playlist.id}/sharing` && response.request().method() === 'PUT',
    )
    await session.page.getByRole('button', { name: 'Отозвать ссылку', exact: true }).click()
    expect((await revokeResponse).status()).toBe(200)
    await expect(session.page.getByRole('main').getByText('Ссылка на плейлист отозвана.', { exact: true })).toBeVisible()
    expect((await guest.context.request.get(`/api/playlists/shared/${shared.token}`)).status()).toBe(404)
    await guest.page.reload()
    await expect(guest.page.getByRole('alert').filter({ hasText: 'Плейлист недоступен' })).toBeVisible()
    const revokedPlaylist = dbQuery<Record<string, unknown> | null>({
      op: 'findOne', collection: 'playlists', filter: { _id: { $oid: playlist.id } },
    })
    expect(revokedPlaylist).toMatchObject({ visibility: 'private', tokenHash: null })
  } finally {
    await closeGuardedContext(guest.context)
    await closeGuardedContext(other.context)
    await closeGuardedContext(session.context)
  }
})

test('[PROD22-FRIENDS][PROD22-BLOCK] sends and accepts a friend request, delivers notifications, blocks and unblocks', async ({ browser }) => {
  const user1 = accounts().worker2
  const user2 = accounts().worker3
  const relationPair = {
    $or: [
      { userLowId: { $oid: user1.id }, userHighId: { $oid: user2.id } },
      { userLowId: { $oid: user2.id }, userHighId: { $oid: user1.id } },
    ],
  }
  const first = await openAs(browser, 'worker2')
  const second = await openAs(browser, 'worker3')
  try {
    await first.page.goto('/friends')
    await first.page.getByRole('textbox', { name: 'Поиск пользователя', exact: true }).fill(user2.username)
    const resultCard = first.page.locator('div.MuiPaper-root').filter({ hasText: `@${user2.username}` })
    await expect(resultCard).toBeVisible()
    const sendResponse = first.page.waitForResponse((response) =>
      new URL(response.url()).pathname === '/api/friends/requests' && response.request().method() === 'POST',
    )
    await resultCard.getByRole('button', { name: 'Добавить в друзья', exact: true }).click()
    const sent = await sendResponse
    expect(sent.status()).toBe(201)
    const relationship = await sent.json() as { status: string; requestId: string }
    expect(relationship.status).toBe('outgoing')
    await expect(first.page.getByText('Ожидает ответа', { exact: true })).toBeVisible()
    const storedPending = dbQuery<Record<string, unknown> | null>({
      op: 'findOne', collection: 'social_relations', filter: { requestId: relationship.requestId },
    })
    expect(storedPending).toMatchObject({ status: 'pending', requesterId: user1.id, recipientId: user2.id })
    const requestNotice = dbQuery<Record<string, unknown> | null>({
      op: 'findOne', collection: 'notifications', filter: { eventKey: `friend.requested:${relationship.requestId}` },
    })
    expect(requestNotice).toMatchObject({ kind: 'friend.requested', recipientId: user2.id, actorId: user1.id })

    await second.page.goto('/friends')
    await second.page.getByRole('tab', { name: /Входящие/ }).click()
    const incomingCard = second.page.locator('div.MuiPaper-root').filter({ hasText: user1.displayName })
    await expect(incomingCard).toBeVisible()
    const acceptResponse = second.page.waitForResponse((response) =>
      new URL(response.url()).pathname === `/api/friends/requests/${relationship.requestId}/accept` && response.request().method() === 'POST',
    )
    await incomingCard.getByRole('button', { name: 'Принять', exact: true }).click()
    expect((await acceptResponse).status()).toBe(200)
    await second.page.getByRole('tab', { name: /Мои друзья/ }).click()
    await expect(second.page.locator('div.MuiPaper-root').filter({ hasText: user1.displayName })).toBeVisible()
    const storedFriends = dbQuery<Record<string, unknown> | null>({
      op: 'findOne', collection: 'social_relations', filter: relationPair,
    })
    expect(storedFriends?.status).toBe('accepted')
    expect(storedFriends?.acceptedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    const friends = await (await second.context.request.get('/api/friends')).json() as { items: Array<{ id: string }> }
    expect(friends.items.map((item) => item.id)).toContain(user1.id)
    const acceptedNotice = dbQuery<Record<string, unknown> | null>({
      op: 'findOne', collection: 'notifications', filter: { eventKey: `friend.accepted:${relationship.requestId}` },
    })
    expect(acceptedNotice).toMatchObject({ kind: 'friend.accepted', recipientId: user1.id, actorId: user2.id })

    await first.page.goto('/notifications')
    const acceptedRow = first.page.locator('div.MuiPaper-root').filter({ hasText: /принимает вашу заявку в друзья/ })
    await expect(acceptedRow).toBeVisible()
    await expect(acceptedRow).toContainText(user2.displayName)
    const markAccepted = first.page.waitForResponse((response) =>
      new URL(response.url()).pathname.endsWith(`/api/notifications/${String(acceptedNotice!._id)}/read`) && response.request().method() === 'PUT',
    )
    await acceptedRow.getByRole('button', { name: 'Отметить прочитанным', exact: true }).click()
    expect((await markAccepted).status()).toBe(204)

    await first.page.goto('/friends')
    await first.page.getByRole('tab', { name: /Мои друзья/ }).click()
    const friendCard = first.page.locator('div.MuiPaper-root').filter({ hasText: user2.displayName })
    await expect(friendCard).toBeVisible()
    await friendCard.getByRole('button', { name: `Действия с другом ${user2.displayName}`, exact: true }).click()
    await first.page.getByRole('menuitem', { name: 'Заблокировать', exact: true }).click()
    await first.page.getByRole('dialog', { name: 'Заблокировать пользователя?' }).getByRole('button', { name: 'Подтвердить', exact: true }).click()
    await expect(first.page.getByRole('tab', { name: /Заблокированные/ })).toBeVisible()
    await first.page.getByRole('tab', { name: /Заблокированные/ }).click()
    const blockedCard = first.page.locator('div.MuiPaper-root').filter({ hasText: user2.displayName })
    await expect(blockedCard).toBeVisible()
    const storedBlock = dbQuery<Record<string, unknown> | null>({
      op: 'findOne', collection: 'social_relations', filter: relationPair,
    })
    expect(storedBlock?.status).toBe('none')
    expect(Boolean(storedBlock?.blockedByLow) || Boolean(storedBlock?.blockedByHigh)).toBe(true)
    const hiddenProfile = await second.context.request.get(`/api/users/by-name/${user1.username}`)
    expect(hiddenProfile.status()).toBe(404)
    await second.page.goto(`/users/${user1.username}`)
    await expect(second.page.getByRole('alert').filter({ hasText: 'Пользователь не найден' })).toBeVisible()

    const unblockResponse = first.page.waitForResponse((response) =>
      new URL(response.url()).pathname.startsWith('/api/friends/blocks/') && response.request().method() === 'DELETE',
    )
    await blockedCard.getByRole('button', { name: 'Разблокировать', exact: true }).click()
    expect((await unblockResponse).status()).toBe(204)
    await expect(first.page.getByRole('tabpanel')).toContainText('Нет заблокированных пользователей.')
    const storedUnblock = dbQuery<Record<string, unknown> | null>({
      op: 'findOne', collection: 'social_relations', filter: relationPair,
    })
    expect(storedUnblock?.blockedByLow).toBe(false)
    expect(storedUnblock?.blockedByHigh).toBe(false)
    expect((await second.context.request.get(`/api/users/by-name/${user1.username}`)).status()).toBe(200)
  } finally {
    await closeGuardedContext(first.context)
    await closeGuardedContext(second.context)
  }
})

test('[PROD22-REPORT][PROD22-UNPUBLISH] files a report, moderates the track and removes media, comments and quota', async ({ browser }) => {
  loadUploadArtifacts()
  expect(uploadedTrackId).toMatch(/^[a-f0-9]{24}$/)
  const admin = accounts().admin
  const user2 = accounts().user2
  const reporter = await openAs(browser, 'user2')
  const moderator = await openAs(browser, 'admin')
  const guest = await openGuest(browser)
  try {
    const reportReason = `Prod22 synthetic report ${runToken}`
    for (let repeat = 0; repeat < 2; repeat += 1) {
      const reportResponse = await apiFetch(reporter.context.request, 'POST', `/api/tracks/${uploadedTrackId}/reports`, { reason: reportReason })
      expect(reportResponse.status()).toBe(204)
    }
    const reportRows = dbQuery<Array<Record<string, unknown>>>({
      op: 'find', collection: 'trackreports', filter: { trackId: { $oid: uploadedTrackId }, reporterId: { $oid: user2.id } },
    })
    expect(reportRows).toHaveLength(1)
    expect(reportRows[0]).toMatchObject({ reason: reportReason, state: 'open' })
    expect((await reporter.context.request.get('/api/tracks/reports')).status()).toBe(403)
    const reportList = await moderator.context.request.get('/api/tracks/reports')
    expect(reportList.status()).toBe(200)
    const reports = await reportList.json() as Array<{ trackId: string; reason: string; state: string }>
    expect(reports.some((item) => item.trackId === uploadedTrackId && item.reason === reportReason)).toBe(true)
    expect((await apiFetch(reporter.context.request, 'POST', `/api/tracks/${uploadedTrackId}/unpublish`, { reason: reportReason })).status()).toBe(403)

    const mfaFile = path.join(process.env.PROD22_STATE_DIR!, 'admin-mfa.json')
    const updatedAuth = Boolean(admin.mfaEnabled) && existsSync(mfaFile)
    if (updatedAuth) {
      const withoutConfirmation = await apiFetch(moderator.context.request, 'POST', `/api/tracks/${uploadedTrackId}/unpublish`, { reason: 'Missing confirmation must fail' })
      expect(withoutConfirmation.status()).toBe(403)
      expect(dbQuery<Record<string, unknown> | null>({ op: 'findOne', collection: 'tracks', filter: { _id: { $oid: uploadedTrackId } } })?.lifecycle).toBe('active')
    }
    let accepted: { _id: string; operationId: string; status: string }
    if (updatedAuth) {
      // PROD-08 merged stack: exercise the real TrackModeration dialog and
      // its MFA-confirmed action; no confirmation token is fabricated.
      await moderator.page.goto(`/tracks/${uploadedTrackId}`)
      await expect(moderator.page.getByRole('heading', { name: uploadedTrackName, exact: true })).toBeVisible()
      const moderation = moderator.page.getByRole('region', { name: 'Модерация' })
      await expect(moderation).toBeVisible()
      await moderation.getByLabel('Причина модерации').fill('Synthetic moderation decision')
      await moderation.getByRole('button', { name: 'Снять трек с публикации', exact: true }).click()
      const dialog = moderator.page.getByRole('dialog', { name: 'Подтвердить снятие трека' })
      await expect(dialog).toBeVisible()
      const mfa = JSON.parse(readFileSync(mfaFile, 'utf8')) as { secret: string; lastStep?: number }
      const currentStep = Math.floor(Date.now() / 30_000)
      if (typeof mfa.lastStep === 'number' && currentStep <= mfa.lastStep) {
        const waitMs = (mfa.lastStep + 1) * 30_000 - Date.now() + 1500
        if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs))
      }
      await dialog.getByLabel('Пароль').fill(process.env.PROD22_ADMIN_PASSWORD!)
      await dialog.getByLabel('Код подтверждения').fill(totpCode(mfa.secret))
      const uiUnpublish = moderator.page.waitForResponse((response) =>
        new URL(response.url()).pathname === `/api/tracks/${uploadedTrackId}/unpublish` && response.request().method() === 'POST', { timeout: 20_000 })
      await dialog.getByRole('button', { name: 'Подтвердить снятие', exact: true }).click()
      const unpublishResponse = await uiUnpublish
      expect(unpublishResponse.status()).toBe(202)
      const deleteOperation = await waitUntil('moderation delete operation', () => {
        const operation = dbQuery<Record<string, unknown> | null>({
          op: 'findOne', collection: 'mediaoperations',
          filter: { kind: 'delete', trackId: { $oid: uploadedTrackId } }, sort: { createdAt: -1 },
        })
        return operation?.operationId ? operation : false
      }, 10_000)
      accepted = { _id: uploadedTrackId, operationId: String(deleteOperation.operationId), status: 'accepted' }
      await expect(dialog).toHaveCount(0)
      await expect(moderation.getByText('Трек снят с публикации. Он удалён из публичного каталога.')).toBeVisible()
    } else {
      const unpublishResponse = await apiFetch(moderator.context.request, 'POST', `/api/tracks/${uploadedTrackId}/unpublish`, {
        reason: 'Synthetic moderation decision',
      })
      expect(unpublishResponse.status()).toBe(202)
      accepted = await unpublishResponse.json() as { _id: string; operationId: string; status: string }
    }
    expect(accepted).toMatchObject({ _id: uploadedTrackId, status: 'accepted' })
    const deletedTrack = dbQuery<Record<string, unknown> | null>({
      op: 'findOne', collection: 'tracks', filter: { _id: { $oid: uploadedTrackId } },
    })
    expect(['deleting', 'deleted']).toContain(deletedTrack?.lifecycle)
    expect(deletedTrack?.moderationRemovedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(deletedTrack?.moderationActorId).toBe(admin.id)
    expect(deletedTrack?.moderationReason).toBe('Synthetic moderation decision')
    const resolved = dbQuery<Array<Record<string, unknown>>>({
      op: 'find', collection: 'trackreports', filter: { trackId: { $oid: uploadedTrackId } },
    })
    expect(resolved).toHaveLength(1)
    expect(resolved[0]).toMatchObject({ state: 'removed', moderatorId: admin.id })
    expect(resolved[0].resolvedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)

    expect((await guest.context.request.get(`/api/tracks/${uploadedTrackId}`)).status()).toBe(404)
    await guest.page.goto(`/tracks/${uploadedTrackId}`)
    await expect(guest.page.getByText('Трек не найден', { exact: true }).first()).toBeVisible()
    await expect(guest.page.getByText(/Возможно, он был удалён/)).toBeVisible()
    const audioAfter = await guest.context.request.get(uploadedAudioUrl, { failOnStatusCode: false })
    expect(audioAfter.status()).toBe(404)
    expect(audioAfter.headers()['cache-control']).toBe('private, no-store')
    const pictureAfter = await guest.context.request.get(uploadedPictureUrl, { failOnStatusCode: false })
    expect(pictureAfter.status()).toBe(404)

    await waitUntil('moderation cleanup finalization', () => {
      const operation = dbQuery<{ state: string; leaseToken?: string } | null>({
        op: 'findOne', collection: 'mediaoperations', filter: { operationId: accepted.operationId },
      })
      const track = dbQuery<{ lifecycle: string } | null>({
        op: 'findOne', collection: 'tracks', filter: { _id: { $oid: uploadedTrackId } },
      })
      return operation?.state === 'done' && track?.lifecycle === 'deleted'
    }, 40_000)
    expect(stagingExists(uploadedOperationId)).toBe(false)
    const storedTrack = dbQuery<Record<string, unknown> | null>({
      op: 'findOne', collection: 'tracks', filter: { _id: { $oid: uploadedTrackId } },
    })
    expect(storedTrack?.lifecycle).toBe('deleted')
    expect(staticFileExists(`audio/${String(storedTrack?.audio)}`)).toBe(false)
    expect(staticFileExists(`picture/${String(storedTrack?.picture)}`)).toBe(false)
    expect(dbQuery<number>({ op: 'count', collection: 'comments', filter: { track_id: { $oid: uploadedTrackId } } })).toBe(0)
    const owner = dbQuery<{ quotaEntries: Array<{ operationId: string; state: string; trackId?: string }> } | null>({
      op: 'findOne', collection: 'users', filter: { _id: { $oid: accounts().user1.id } }, projection: { quotaEntries: 1 },
    })
    expect(owner?.quotaEntries.some((entry) => entry.trackId === uploadedTrackId)).toBe(false)
    const deletedEvent = dbQuery<Record<string, unknown> | null>({
      op: 'findOne', collection: 'cacheevents', filter: { eventId: `track.deleted:${uploadedTrackId}` },
    })
    expect(deletedEvent).not.toBeNull()
    if (updatedAuth) {
      const audit = dbQuery<Record<string, unknown> | null>({
        op: 'findOne', collection: 'adminaudit', filter: { action: 'track.unpublish', targetId: { $exists: true } },
      })
      expect(audit?.actorId).toBe(admin.id)
    }
  } finally {
    await closeGuardedContext(guest.context)
    await closeGuardedContext(moderator.context)
    await closeGuardedContext(reporter.context)
  }
})

test('[PROD22-ERRORS] covers 4xx/5xx boundaries, rejected CSRF, failed-job cleanup and a clean retry', async ({ browser }) => {
  loadUploadArtifacts()
  const user = accounts().worker3
  const session = await openAs(browser, 'worker3')
  const guest = await openGuest(browser)
  try {
    const unauthorized = await guest.context.request.get('/api/queue')
    expect(unauthorized.status()).toBe(401)
    expect(unauthorized.headers()['cache-control']).toContain('no-store')
    expect((await unauthorized.json()).error.code).toBe('UNAUTHORIZED')

    const missingCsrf = await session.context.request.post('/api/auth/logout', { headers: { origin: new URL(baseURL).origin } })
    expect(missingCsrf.status()).toBe(403)
    expect((await missingCsrf.json()).error.code).toBe('FORBIDDEN')
    const foreignOrigin = await session.context.request.post('/api/auth/logout', { headers: { origin: 'https://foreign.invalid', 'x-gurach-request': '1' } })
    expect(foreignOrigin.status()).toBe(403)
    expect((await session.context.request.get('/api/auth/me')).status()).toBe(200)

    const missing = await guest.context.request.get('/api/tracks/ffffffffffffffffffffffff')
    expect(missing.status()).toBe(404)
    expect((await missing.json()).error.code).toBe('NOT_FOUND')
    await guest.page.goto('/tracks/ffffffffffffffffffffffff')
    await expect(guest.page.getByText('Трек не найден', { exact: true }).first()).toBeVisible()

    const wrongContentType = await session.context.request.post('/api/tracks', { headers: browserHeaders({ 'content-type': 'application/json' }), data: '{}' })
    expect(wrongContentType.status()).toBe(415)

    const duplicateSync = await uploadMultipart(session.context.request, {
      name: `Prod22 Sync Duplicate ${runToken}`,
      artist: 'Prod22 Synthetic Artist',
      audio: { name: 'upload-b.mp3', mimeType: 'audio/mpeg', buffer: readFixture('upload-b.mp3') },
      picture: { name: 'cover.png', mimeType: 'image/png', buffer: readFixture('cover.png') },
    }, false)
    expect(duplicateSync.status()).toBe(409)
    const duplicateBody = await duplicateSync.json() as { error: { code: string; duplicateReason: string; existingTrackId: string } }
    expect(duplicateBody.error.code).toBe('TRACK_DUPLICATE')
    expect(duplicateBody.error.existingTrackId).toBe(retryTrackId)
    expect(duplicateBody.error.duplicateReason).toBe('file_sha256')

    const invalidName = `Prod22 Invalid ${runToken}`
    const invalidUpload = await uploadMultipart(session.context.request, {
      name: invalidName,
      artist: 'Prod22 Synthetic Artist',
      audio: { name: 'invalid.mp3', mimeType: 'audio/mpeg', buffer: readFixture('invalid.mp3') },
      picture: { name: 'cover.png', mimeType: 'image/png', buffer: readFixture('cover.png') },
    }, true)
    expect(invalidUpload.status()).toBe(202)
    const invalidJob = await invalidUpload.json() as { operationId: string; trackId: string }
    const failed = await waitForAcceptedUpload(session.context.request, invalidJob.operationId)
    expect(failed.data.status).toBe('failed')
    await waitUntil('invalid upload cleanup', () => {
      const operation = dbQuery<Record<string, unknown> | null>({
        op: 'findOne', collection: 'mediaoperations', filter: { operationId: invalidJob.operationId },
      })
      return operation?.state === 'done' && !dirExists(path.posix.join(process.env.PROD22_STAGING_DIR!, invalidJob.operationId))
    }, 35_000)
    const failedOperation = dbQuery<Record<string, unknown>>({
      op: 'findOne', collection: 'mediaoperations', filter: { operationId: invalidJob.operationId },
    })
    expect(failedOperation).toMatchObject({ result: 'failed', state: 'done' })
    expect(dbQuery({ op: 'findOne', collection: 'tracks', filter: { _id: { $oid: invalidJob.trackId } } })).toBeNull()
    expect(dbQuery<number>({ op: 'count', collection: 'tracks', filter: { ownerId: { $oid: user.id }, name: invalidName } })).toBe(0)
    const quotaAfterFailure = dbQuery<{ quotaEntries: Array<{ operationId: string }> } | null>({
      op: 'findOne', collection: 'users', filter: { _id: { $oid: user.id } }, projection: { quotaEntries: 1 },
    })
    expect(quotaAfterFailure?.quotaEntries.some((entry) => entry.operationId === invalidJob.operationId)).toBe(false)

    const recoveryName = `Prod22 Recovery ${runToken}`
    const recoveryUpload = await uploadMultipart(session.context.request, {
      name: recoveryName,
      artist: 'Prod22 Synthetic Artist',
      audio: { name: 'upload-c.mp3', mimeType: 'audio/mpeg', buffer: readFixture('upload-c.mp3') },
      picture: { name: 'cover-b.png', mimeType: 'image/png', buffer: readFixture('cover-b.png') },
    }, true)
    expect(recoveryUpload.status()).toBe(202)
    const recoveryJob = await recoveryUpload.json() as { operationId: string; trackId: string }
    const published = await waitForAcceptedUpload(session.context.request, recoveryJob.operationId)
    expect(published.data.status).toBe('published')
    expect(published.data.trackId).toBe(recoveryJob.trackId)
    expect(dbQuery<Record<string, unknown> | null>({ op: 'findOne', collection: 'tracks', filter: { _id: { $oid: recoveryJob.trackId } } }))
      .toMatchObject({ name: recoveryName, lifecycle: 'active', ownerId: user.id })
  } finally {
    await closeGuardedContext(guest.context)
    await closeGuardedContext(session.context)
  }
})
