import { expect, test } from '@playwright/test'

const catalogs = [
  { source: 'musicbrainz', label: 'MusicBrainz', scope: 'recording', scopeLabel: 'Жанр записи' },
  { source: 'theaudiodb', label: 'TheAudioDB', scope: 'recording', scopeLabel: 'Жанр записи' },
  { source: 'discogs', label: 'Discogs', scope: 'release', scopeLabel: 'Жанр релиза' },
] as const

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=', 'base64')

for (const { source, label, scope, scopeLabel } of catalogs) {
  test(`${label} ignores a disabled lookup and replaces stale version metadata before publishing`, async ({ context, page }) => {
    await context.addCookies([{ name: 'gurach_session', value: 'a'.repeat(43), domain: '127.0.0.1', path: '/', httpOnly: true }])
    const name = `${label} acceptance track`
    const studioIds = { recordingMbid: '10000000-0000-4000-8000-000000000001', releaseMbid: '20000000-0000-4000-8000-000000000001' }
    const liveIds = { recordingMbid: '10000000-0000-4000-8000-000000000002', releaseMbid: '20000000-0000-4000-8000-000000000002' }
    const candidate = (live: boolean) => ({
      ...(source === 'musicbrainz' ? (live ? liveIds : studioIds) : { catalogId: live ? '102' : '101', releaseMbid: null }),
      name: live ? `${name} (Live)` : name, artist: 'Fixture artist', album: live ? 'Live edition' : 'Studio edition',
      sources: [source], confidence: 1, durationMs: null, edition: null, version: live ? 'Live' : null, year: null,
    })
    const evidence = (live: boolean) => ({ genre: live ? 'House' : 'Ambient', rawTag: live ? 'House' : 'Ambient', source, scope, confidence: 1 })
    const requests: string[] = []
    const delayed = Promise.withResolvers<void>()
    const completed = Promise.withResolvers<void>()
    await page.route('**/api/metadata/search', async route => {
      const body = route.request().postDataJSON()
      expect(body.source).toBe(source)
      requests.push(body.name)
      if (body.name === 'Delayed fixture') {
        await delayed.promise
        await route.fulfill({ json: { candidates: [{ ...candidate(false), album: 'Stale suggestion' }], recommendedIndex: null } }).catch(() => {})
        completed.resolve()
      } else {
        const candidates = body.name === 'Missing fixture' ? [] : [candidate(body.name.endsWith(' (Live)'))]
        await route.fulfill({ json: { candidates, recommendedIndex: null } })
      }
    })
    await page.route('**/api/metadata/details', async route => {
      const body = route.request().postDataJSON()
      expect(body.source).toBe(source)
      const live = body.recordingMbid === liveIds.recordingMbid || body.catalogId === '102'
      const details = candidate(live)
      if ('catalogId' in details) expect(body).toMatchObject({ catalogId: details.catalogId, name: details.name, artist: details.artist })
      else expect(body).toMatchObject(live ? liveIds : studioIds)
      await route.fulfill({ json: { ...details, artworkUrl: null, genreEvidence: [evidence(live)], sourceStatuses: { [source]: 'available' } } })
    })

    await page.goto('/upload')
    const toggle = page.getByRole('checkbox', { name: label, exact: true })
    if (source !== 'musicbrainz') await page.getByRole('checkbox', { name: 'MusicBrainz', exact: true }).uncheck()
    await toggle.check()
    const group = page.getByRole('group', { name: label, exact: true })
    const title = page.getByRole('textbox', { name: /Название трека/ })
    const album = page.getByRole('textbox', { name: 'Альбом', exact: true })
    const genres = page.getByRole('textbox', { name: 'Жанры', exact: true })
    await page.getByLabel('Аудиофайл').setInputFiles({ name: 'track.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from('audio fixture') })
    await page.locator('input[name=picture]').setInputFiles({ name: 'cover.png', mimeType: 'image/png', buffer: png })
    await page.getByLabel('Исполнитель', { exact: true }).fill('Fixture artist')
    try {
      await title.fill('Delayed fixture')
      await expect.poll(() => requests).toEqual(['Delayed fixture'])
      await expect(group.getByRole('status')).toHaveText('Ищем…')
      await toggle.uncheck()
      await title.fill('Missing fixture')
    } finally { delayed.resolve() }
    await completed.promise
    await expect(group).toHaveCount(0)
    await page.waitForTimeout(800) // Allow the full debounce interval to elapse while the source is disabled.
    expect(requests).toEqual(['Delayed fixture'])
    await toggle.check()
    await expect(group.getByRole('status')).toHaveText('Совпадений нет. Уточните название или исполнителя.')
    await expect(group.getByRole('button', { name: /Stale suggestion/ })).toHaveCount(0)

    await title.fill(name)
    await group.getByRole('button', { name: /Studio edition/ }).click()
    await expect(group.getByText(`Ambient · ${label} · ${scopeLabel}`)).toBeVisible()
    await group.getByRole('button', { name: 'Применить выбранные поля' }).click()
    await expect(album).toHaveValue('Studio edition')
    await expect(genres).toHaveValue('Ambient')
    await genres.fill('Ambient\nManual genre')

    await title.fill(`${name} (Live)`)
    await expect(album).toHaveValue('')
    await expect(genres).toHaveValue('Manual genre')
    await group.getByRole('button', { name: /Live edition/ }).click()
    await expect(group.getByText(`House · ${label} · ${scopeLabel}`)).toBeVisible()
    await group.getByRole('checkbox', { name: 'Жанры', exact: true }).check()
    await group.getByRole('button', { name: 'Применить выбранные поля' }).click()
    await expect(album).toHaveValue('Live edition')
    await genres.fill('House\nManual genre')
    await album.fill('Corrected live edition')
    await toggle.uncheck()
    await expect(album).toHaveValue('Corrected live edition')
    await page.getByRole('button', { name: 'Загрузить трек', exact: true }).click()
    await expect(page).toHaveURL(/\/tracks\/[a-f0-9]{24}$/, { timeout: 15_000 })
    await page.reload()
    await expect(page.getByRole('main').getByText('Corrected live edition', { exact: true })).toBeVisible()
    const id = page.url().split('/').at(-1)
    const response = await page.request.get(`/api/tracks/${id}`)
    expect(response.ok()).toBe(true)
    const track = await response.json()
    expect(track).toMatchObject({ name: `${name} (Live)`, album: 'Corrected live edition', genres: ['House', 'Manual genre'],
      provenance: { albumSource: 'manual', genreEvidence: [evidence(true)], pictureSource: 'manual' } })
    expect(track.externalIds).toEqual(source === 'musicbrainz' ? liveIds : source === 'theaudiodb' ? { audioDbTrackId: '102' } : { discogsReleaseId: '102' })
    expect(requests).toEqual(['Delayed fixture', 'Missing fixture', name, `${name} (Live)`])
  })
}
