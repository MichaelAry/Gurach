import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './tests/e2e',
  // The exhaustive PROD-23 matrix runs through `npm run test:e2e:prod23`.
  testIgnore: ['production-cookie.spec.ts', 'accessibility-acceptance.spec.ts'],
  fullyParallel: false,
  // The fixture shares account language preferences across login sessions.
  // Cross-tab concurrency is exercised explicitly within the relevant tests.
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:3200',
    storageState: { cookies: [{ name: 'NEXT_LOCALE', value: 'ru', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] },
    ...devices['Desktop Chrome'],
  },
  webServer: [
    {
      command: 'node tests/e2e/api-fixture.mjs',
      url: 'http://127.0.0.1:5300/health',
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
      name: 'Fixture API',
    },
    {
      command: 'npm run dev -- --hostname 127.0.0.1 --port 3200',
      url: 'http://127.0.0.1:3200/tracks',
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: {
        API_URL: process.env.API_URL ?? 'http://127.0.0.1:5300',
        APP_ORIGIN: 'http://127.0.0.1:3200',
        NEXT_DIST_DIR: process.env.NEXT_DIST_DIR ?? '.next-e2e',
      },
      name: 'Next client',
    },
  ],
})
