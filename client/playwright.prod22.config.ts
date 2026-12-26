import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests/prod22',
  testMatch: 'prod22.spec.ts',
  globalSetup: './tests/prod22/global-setup.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: process.env.PROD22_PLAYWRIGHT_JSON
    ? [['list'], ['json', { outputFile: process.env.PROD22_PLAYWRIGHT_JSON }]]
    : 'list',
  outputDir: process.env.PROD22_PLAYWRIGHT_OUTPUT ?? './test-results-prod22',
  use: {
    baseURL: process.env.PROD22_BASE_URL,
    ignoreHTTPSErrors: process.env.PROD22_IGNORE_HTTPS_ERRORS === '1',
    launchOptions: process.env.PROD22_HOST_RESOLVER_RULE
      ? { args: [`--host-resolver-rules=${process.env.PROD22_HOST_RESOLVER_RULE}`] }
      : {},
    locale: 'ru-RU',
    viewport: { width: 1280, height: 900 },
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
})
