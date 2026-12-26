import { defineConfig } from '@playwright/test'

// PROD-23 accepts one engine at a time on its own ports so several workers or
// browsers can run in parallel without sharing cookies or fixture state.
const engine = (process.env.PROD23_BROWSER ?? 'chromium') as 'chromium' | 'firefox' | 'webkit'
const port = Number(process.env.PROD23_PORT ?? 3210)
const apiPort = Number(process.env.PROD23_API_PORT ?? 5310)
const origin = `http://127.0.0.1:${port}`
const apiOrigin = `http://127.0.0.1:${apiPort}`

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: 'accessibility-acceptance.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  outputDir: `./test-results-prod23/${engine}`,
  use: {
    baseURL: origin,
    browserName: engine,
    viewport: { width: 1280, height: 900 },
    ...(engine === 'webkit' && process.env.PROD23_WEBKIT_EXECUTABLE
      ? { launchOptions: { executablePath: process.env.PROD23_WEBKIT_EXECUTABLE } }
      : {}),
    storageState: { cookies: [{ name: 'NEXT_LOCALE', value: 'ru', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] },
  },
  webServer: [
    {
      command: 'node tests/e2e/api-fixture.mjs',
      url: `${apiOrigin}/health`,
      reuseExistingServer: false,
      timeout: 30_000,
      env: { FIXTURE_API_PORT: String(apiPort) },
      name: 'Fixture API',
    },
    {
      command: `npm run dev -- --hostname 127.0.0.1 --port ${port}`,
      url: `${origin}/tracks`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        API_URL: process.env.API_URL ?? apiOrigin,
        APP_ORIGIN: origin,
        NEXT_DIST_DIR: process.env.NEXT_DIST_DIR ?? '.next-e2e',
      },
      name: 'Next client',
    },
  ],
})
