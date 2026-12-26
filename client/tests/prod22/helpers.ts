import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, type APIRequestContext, type APIResponse, type Browser, type BrowserContext, type Page, type Response as PlaywrightResponse } from '@playwright/test'
import { boundaryLoginDelayMs, guardApiRequest, guardBrowserContext } from './request-guard'

export const baseURL = process.env.PROD22_BASE_URL!
export const origin = new URL(baseURL).origin
export const fixturesDir = process.env.PROD22_FIXTURES_DIR!
export const runToken = process.env.PROD22_RUN_TOKEN ?? 'prod22'

export interface SyntheticAccount {
  id: string
  username: string
  displayName: string
  role: string
  mfaEnabled?: boolean
}

export type Role = 'user1' | 'user2' | 'admin' | 'auth' | 'worker1' | 'worker2' | 'worker3'

export function accounts(): Record<Role, SyntheticAccount> {
  const stateDir = process.env.PROD22_STATE_DIR
  if (!stateDir) throw new Error('PROD22_STATE_DIR is not set')
  return JSON.parse(readFileSync(path.join(stateDir, 'accounts.json'), 'utf8')) as Record<Role, SyntheticAccount>
}

export function fixture(name: string): string {
  return path.join(fixturesDir, name)
}

export function readFixture(name: string): Buffer {
  return readFileSync(fixture(name))
}

export function localeCookie() {
  return {
    name: 'NEXT_LOCALE',
    value: 'ru',
    domain: new URL(baseURL).hostname,
    path: '/',
  }
}

export async function openAs(browser: Browser, role: Role): Promise<{ context: BrowserContext; page: Page }> {
  const stateDir = process.env.PROD22_STATE_DIR
  if (!stateDir) throw new Error('PROD22_STATE_DIR is not set')
  const context = await browser.newContext({
    baseURL,
    storageState: path.join(stateDir, `${role}.json`),
    locale: 'ru-RU',
    viewport: { width: 1280, height: 900 },
  })
  await guardBrowserContext(context)
  await context.addCookies([
    localeCookie(),
    { name: 'NEXT_LOCALE', value: 'ru', domain: new URL(baseURL).hostname, path: '/' },
  ])
  const page = await context.newPage()
  guardApiRequest(page.request)
  return { context, page }
}

export async function openGuest(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    baseURL,
    locale: 'ru-RU',
    viewport: { width: 1280, height: 900 },
  })
  await guardBrowserContext(context)
  await context.addCookies([localeCookie()])
  const page = await context.newPage()
  guardApiRequest(page.request)
  return { context, page }
}

export function browserHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { origin, 'x-gurach-request': '1', ...extra }
}

export async function apiFetch(
  request: APIRequestContext,
  method: string,
  pathname: string,
  body?: unknown,
  extraHeaders: Record<string, string> = {},
): Promise<APIResponse> {
  guardApiRequest(request)
  const headers = browserHeaders(extraHeaders)
  if (body !== undefined) headers['content-type'] = 'application/json'
  return request.fetch(pathname, {
    method,
    headers,
    data: body === undefined ? undefined : JSON.stringify(body),
    failOnStatusCode: false,
  })
}

export async function apiJson<T = unknown>(
  request: APIRequestContext,
  method: string,
  pathname: string,
  body?: unknown,
  extraHeaders: Record<string, string> = {},
): Promise<{ response: APIResponse; data: T }> {
  const response = await apiFetch(request, method, pathname, body, extraHeaders)
  const data = response.status() === 204 ? undefined as T : await response.json() as T
  return { response, data }
}

export async function uploadMultipart(
  request: APIRequestContext,
  fields: {
    name: string
    artist?: string
    text?: string
    audio: { name: string; mimeType: string; buffer: Buffer }
    picture: { name: string; mimeType: string; buffer: Buffer }
  },
  background = true,
) {
  guardApiRequest(request)
  const multipart: Record<string, string | { name: string; mimeType: string; buffer: Buffer }> = {
    name: fields.name,
    artist: fields.artist ?? '',
    text: fields.text ?? '',
    catalogMetadata: JSON.stringify({ album: '', genres: [], albumSource: 'manual', pictureSource: 'manual', genreEvidence: [] }),
    audio: fields.audio,
    picture: fields.picture,
  }
  return request.post('/api/tracks', {
    headers: browserHeaders(background ? { 'x-gurach-upload-mode': 'background', 'x-upload-mode': 'background' } : {}),
    multipart,
    failOnStatusCode: false,
  })
}

export async function waitForAcceptedUpload(request: APIRequestContext, operationId: string, timeoutMs = 30_000) {
  guardApiRequest(request)
  const deadline = Date.now() + timeoutMs
  let last: { response: APIResponse; data: Record<string, unknown> } | undefined
  while (Date.now() < deadline) {
    const response = await request.get(`/api/tracks/uploads/${encodeURIComponent(operationId)}`)
    const data = response.ok() ? await response.json() as Record<string, unknown> : {}
    last = { response, data }
    if (data.status === 'published' && typeof data.trackId === 'string') return { response, data }
    if (data.status === 'failed') return { response, data }
    await new Promise((resolve) => setTimeout(resolve, 600))
  }
  throw new Error(`Upload ${operationId} did not finish: ${JSON.stringify(last?.data ?? {})}`)
}

export async function catalogPage(request: APIRequestContext, count = 100) {
  guardApiRequest(request)
  const response = await request.get(`/api/tracks?count=${count}`)
  expect(response.ok()).toBe(true)
  return await response.json() as { items: Array<{ _id: string; name: string; artist?: string | null; audio: string | null; picture: string | null; listens: number; duration: number | null }>; nextCursor: string | null }
}

export async function allCatalogTracks(request: APIRequestContext) {
  guardApiRequest(request)
  const tracks: Array<{ _id: string; name: string; artist?: string | null; audio: string | null; picture: string | null; listens: number; duration: number | null }> = []
  let cursor: string | null = null
  let pages = 0
  do {
    const query = new URLSearchParams({ count: '100', ...(cursor ? { cursor } : {}) })
    const response = await request.get(`/api/tracks?${query}`)
    expect(response.ok()).toBe(true)
    const page = await response.json() as { items: typeof tracks; nextCursor: string | null }
    tracks.push(...page.items)
    cursor = page.nextCursor
    pages += 1
    if (pages > 20) throw new Error('Catalogue pagination did not terminate')
  } while (cursor)
  return tracks
}

export function dbQuery<T = unknown>(query: Record<string, unknown>): T {
  const helper = process.env.PROD22_DB_HELPER
  if (!helper) throw new Error('PROD22_DB_HELPER is not set')
  const output = execFileSync(process.execPath, [helper], {
    input: JSON.stringify(query),
    env: process.env,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    timeout: 25_000,
  })
  return JSON.parse(output) as T
}

export function fileExists(filePath: string): boolean {
  const container = process.env.PROD22_FILE_CONTAINER
  if (container) {
    return spawnSync('docker', ['exec', container, 'test', '-f', filePath], { timeout: 10_000 }).status === 0
  }
  return existsSync(filePath)
}

export function dirExists(dirPath: string): boolean {
  const container = process.env.PROD22_FILE_CONTAINER
  if (container) {
    return spawnSync('docker', ['exec', container, 'test', '-d', dirPath], { timeout: 10_000 }).status === 0
  }
  return existsSync(dirPath)
}

export function staticFileExists(relativePath: string): boolean {
  const root = process.env.PROD22_STATIC_DIR
  if (!root) throw new Error('PROD22_STATIC_DIR is not set')
  return fileExists(path.posix.join(root, relativePath))
}

export function stagingExists(...parts: string[]): boolean {
  const root = process.env.PROD22_STAGING_DIR
  if (!root) throw new Error('PROD22_STAGING_DIR is not set')
  return existsSyncSafe(path.posix.join(root, ...parts))
}

function existsSyncSafe(filePath: string): boolean {
  return fileExists(filePath)
}

export async function waitUntil<T>(description: string, check: () => Promise<T | false | null | undefined> | T | false | null | undefined, timeout = 25_000, interval = 500): Promise<T> {
  const deadline = Date.now() + timeout
  let lastError: unknown
  while (Date.now() < deadline) {
    try {
      const value = await check()
      if (value) return value
    } catch (error) { lastError = error }
    await new Promise((resolve) => setTimeout(resolve, interval))
  }
  throw new Error(`Timed out waiting for ${description}${lastError instanceof Error ? `: ${lastError.message}` : ''}`)
}

export function objectIdFilter(hex: string) {
  return { $oid: hex }
}

export async function submitLoginThroughUi(
  page: Page,
  context: BrowserContext,
  username: string,
  password: string,
): Promise<PlaywrightResponse> {
  await page.getByLabel('Имя пользователя').fill(username)
  await page.getByLabel('Пароль').fill(password)
  for (let attempt = 0; ; attempt += 1) {
    const responsePromise = page.waitForResponse((response) =>
      new URL(response.url()).pathname === '/api/auth/login' && response.request().method() === 'POST')
    await page.getByRole('button', { name: 'Войти', exact: true }).click()
    const response = await responsePromise
    if (response.status() !== 429) return response
    const payload = await response.json().catch(() => null) as { error?: { code?: unknown } } | null
    const cookies = await context.cookies(baseURL)
    const delay = boundaryLoginDelayMs({
      retryAfter: response.headers()['retry-after'],
      errorCode: payload?.error?.code,
      sessionCookiePresent: cookies.some((cookie) => cookie.name === '__Host-gurach_session'),
      attempt,
    })
    await page.waitForTimeout(delay)
  }
}

export async function markPagesReady(page: Page, pathname = '/tracks') {
  await page.goto(pathname)
  await expect(page.getByRole('main')).toBeVisible()
}
