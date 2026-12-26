import { expect, test } from '@playwright/test'
test('sets and clears host-only Secure HttpOnly production cookie through HTTPS under enforced CSP without app HSTS', async ({ page, context }) => {
  await page.addInitScript(() => {
    const violations: unknown[] = []
    ;(window as unknown as { __cspViolations: unknown[] }).__cspViolations = violations
    window.addEventListener('securitypolicyviolation', (event) => {
      violations.push({ directive: event.violatedDirective, blockedURI: event.blockedURI })
    })
  })
  const loginPage = await page.goto('/login?returnTo=/tracks')
  const headers = loginPage!.headers()
  const csp = headers['content-security-policy']
  expect(csp).toContain("default-src 'self'")
  expect(csp).toContain("frame-ancestors 'none'")
  expect(csp).toContain("font-src 'self'")
  expect(csp).toContain('worker-src')
  expect(csp).toContain('upgrade-insecure-requests')
  expect(csp).not.toContain("'unsafe-eval'")
  expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/)
  expect(headers['x-content-type-options']).toBe('nosniff')
  expect(headers['x-frame-options']).toBe('DENY')
  expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin')
  expect(headers['permissions-policy']).toContain('camera=()')
  // HSTS belongs to an explicitly approved ingress domain, not the Next app.
  expect(headers['strict-transport-security']).toBeUndefined()
  const nonce = /'nonce-([^']+)'/.exec(csp ?? '')?.[1]
  expect(nonce).toBeTruthy()
  const scriptNonce = await page.locator('script[nonce]').first().evaluate((element) => (element as HTMLScriptElement).nonce)
  expect(scriptNonce).toBe(nonce!)

  await page.getByRole('textbox', { name: /Username/ }).fill('fixture_user')
  await page.getByLabel('Password').fill('fixture password long')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page).toHaveURL('/tracks')
  const cookie = (await context.cookies()).find((item) => item.name === '__Host-gurach_session')
  expect(cookie).toBeDefined()
  expect(cookie).toMatchObject({ secure: true, httpOnly: true, sameSite: 'Lax', path: '/', domain: '127.0.0.1' })
  expect(await page.evaluate(() => document.cookie)).not.toContain('__Host-gurach_session')
  await expect.poll(() => page.evaluate(() => (window as unknown as { __cspViolations: unknown[] }).__cspViolations)).toEqual([])
  await page.getByRole('button', { name: 'Sign out', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Sign in', exact: true })).toBeVisible()
  expect((await context.cookies()).some((item) => item.name === '__Host-gurach_session')).toBe(false)
})
