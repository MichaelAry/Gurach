#!/usr/bin/env node
// PROD-23: run the accessibility acceptance matrix sequentially per available
// Playwright engine, each on its own Next and fixture API ports.
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, firefox, webkit } from '@playwright/test'

const clientDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const cli = resolve(clientDir, 'node_modules/@playwright/test/cli.js')
const engines = { chromium, firefox, webkit }
const requested = (process.env.PROD23_BROWSERS ?? 'chromium,firefox,webkit')
  .split(',').map(value => value.trim()).filter(Boolean)
const portBase = Number(process.env.PROD23_PORT_BASE ?? 3270)
const apiPortBase = Number(process.env.PROD23_API_PORT_BASE ?? 5370)
const stride = 10
const extraArgs = process.argv.slice(2)
const spec = extraArgs.length ? extraArgs : ['tests/e2e/accessibility-acceptance.spec.ts']

const results = []
for (const [index, name] of requested.entries()) {
  const browserType = engines[name]
  if (!browserType) {
    results.push({ engine: name, status: 'skipped', reason: 'unknown Playwright engine' })
    continue
  }
  const launchOptions = name === 'webkit' && process.env.PROD23_WEBKIT_EXECUTABLE
    ? { executablePath: process.env.PROD23_WEBKIT_EXECUTABLE }
    : {}
  let reason = ''
  try {
    const probe = await browserType.launch({ headless: true, ...launchOptions })
    await probe.close()
  } catch (error) {
    reason = String(error).split('\n').find(line => line.trim()) ?? 'launch failed'
    results.push({ engine: name, status: 'skipped', reason })
    console.log(`[PROD-23] ${name}: skipped (${reason})`)
    continue
  }

  const port = portBase + index * stride
  const apiPort = apiPortBase + index * stride
  const distDir = process.env.NEXT_DIST_DIR ?? '.next-e2e'
  console.log(`[PROD-23] ${name}: sequential run on client ${port}, fixture ${apiPort}`)
  const result = spawnSync(process.execPath, [
    cli, 'test', '--config', 'playwright.prod23.config.ts', ...spec,
  ], {
    cwd: clientDir,
    stdio: 'inherit',
    env: {
      ...process.env,
      CI: '1',
      PROD23_BROWSER: name,
      PROD23_PORT: String(port),
      PROD23_API_PORT: String(apiPort),
      NEXT_DIST_DIR: distDir,
    },
  })
  results.push({ engine: name, status: result.status === 0 ? 'passed' : 'failed', port, apiPort, exitCode: result.status })
}

const directory = resolve(clientDir, 'test-results-prod23')
mkdirSync(directory, { recursive: true })
const summary = { ranAt: new Date().toISOString(), results }
writeFileSync(resolve(directory, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`)
console.log(JSON.stringify(summary, null, 2))
const executed = results.filter(result => result.status !== 'skipped')
const failed = results.some(result => result.status === 'failed')
if (!executed.length || failed) process.exitCode = 1
