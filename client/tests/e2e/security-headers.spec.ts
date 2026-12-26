import { expect, test } from '@playwright/test'

const sharedToken = 's'.repeat(43)

test('serves enforced security headers and a nonce-compatible CSP without browser violations', async ({ page, request }) => {
  const apiResponse = await request.get('/api/tracks?count=1')
  expect(apiResponse.ok()).toBe(true)
  const apiHeaders = apiResponse.headers()
  expect(apiHeaders['x-content-type-options']).toBe('nosniff')
  expect(apiHeaders['referrer-policy']).toBe('strict-origin-when-cross-origin')
  expect(apiHeaders['x-frame-options']).toBe('DENY')
  expect(apiHeaders['permissions-policy']).toContain('camera=()')
  expect(apiHeaders['permissions-policy']).toContain('microphone=()')
  expect(apiHeaders['permissions-policy']).toContain('geolocation=()')
  expect(apiHeaders['content-security-policy']).toContain("frame-ancestors 'none'")
  expect(apiHeaders['content-security-policy']).toContain("object-src 'none'")
  expect(apiHeaders['content-security-policy-report-only']).toBeUndefined()
  expect(apiHeaders['strict-transport-security']).toBeUndefined()
  expect(apiHeaders['content-security-policy']).not.toContain('upgrade-insecure-requests')

  await page.addInitScript(() => {
    const violations: unknown[] = []
    ;(window as unknown as { __cspViolations: unknown[] }).__cspViolations = violations
    window.addEventListener('securitypolicyviolation', (event) => {
      violations.push({ directive: event.violatedDirective, blockedURI: event.blockedURI })
    })
  })
  const response = await page.goto('/tracks')
  expect(response?.status()).toBe(200)
  const headers = response!.headers()
  const csp = headers['content-security-policy']
  expect(csp).toContain("default-src 'self'")
  expect(csp).toContain("'strict-dynamic'")
  expect(csp).toContain("style-src 'self' 'unsafe-inline'")
  expect(csp).toContain("font-src 'self'")
  expect(csp).toContain("worker-src 'self' blob:")
  expect(csp).toContain('blob:')
  expect(csp).toContain(`'nonce-`)
  expect(csp).toMatch(/script-src 'self' 'nonce-[^']+' 'strict-dynamic'/) 
  expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/)
  expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin')
  expect(headers['x-content-type-options']).toBe('nosniff')
  expect(headers['permissions-policy']).toBeTruthy()
  expect(headers['x-frame-options']).toBe('DENY')
  expect(headers['strict-transport-security']).toBeUndefined()
  expect(csp).not.toContain('upgrade-insecure-requests')

  const nonce = /'nonce-([^']+)'/.exec(csp ?? '')?.[1]
  expect(nonce).toBeTruthy()
  const scriptNonce = await page.locator('script[nonce]').first().evaluate((element) => (element as HTMLScriptElement).nonce)
  expect(scriptNonce).toBe(nonce!)

  await page.getByRole('main').getByRole('button', { name: 'Играть Track 1', exact: true }).click()
  await expect.poll(() => page.locator('audio').evaluate((node: HTMLAudioElement) => node.readyState)).toBeGreaterThanOrEqual(2)
  await expect.poll(() => page.evaluate(() => (window as unknown as { __cspViolations: unknown[] }).__cspViolations)).toEqual([])
})

test('keeps shared playlist paths out of referrers, shared caches and indexing', async ({ request }) => {
  const pageResponse = await request.get(`/playlists/shared/${sharedToken}`)
  expect(pageResponse.status()).toBe(200)
  expect(pageResponse.headers()['referrer-policy']).toBe('no-referrer')
  expect(pageResponse.headers()['cache-control']).toContain('no-store')
  expect(pageResponse.headers()['cache-control']).not.toContain('public')
  expect(pageResponse.headers()['x-robots-tag']).toContain('noindex')
  expect(pageResponse.headers()['content-security-policy']).toContain("frame-ancestors 'none'")
  expect(pageResponse.headers()['x-content-type-options']).toBe('nosniff')

  const apiResponse = await request.get(`/api/playlists/shared/${sharedToken}`)
  expect(apiResponse.headers()['referrer-policy']).toBe('no-referrer')
  expect(apiResponse.headers()['cache-control']).toBe('private, no-store')
  expect(apiResponse.headers()['content-security-policy']).toContain("frame-ancestors 'none'")
  await apiResponse.dispose()
})
