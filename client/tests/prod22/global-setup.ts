import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { request, type APIRequestContext, type APIResponse, type FullConfig } from '@playwright/test'
import { boundaryLoginDelayMs, guardApiRequest, rawApiFetch } from './request-guard'
import { sleep } from './rate-limit-core'
import { totpCode } from './mfa'

interface AccountSeed {
  username: string
  password: string
  mfaSecret?: string
}

const roles = [
  ['user1', 'USER1'],
  ['user2', 'USER2'],
  ['admin', 'ADMIN'],
  ['worker1', 'WORKER1'],
  ['worker2', 'WORKER2'],
  ['worker3', 'WORKER3'],
  ['auth', 'AUTH'],
] as const

async function loginWithBoundaryRetry(
  context: APIRequestContext,
  origin: string,
  username: string,
  password: string,
): Promise<APIResponse> {
  for (let attempt = 0; ; attempt += 1) {
    const response = await rawApiFetch(context, '/api/auth/login', {
      method: 'POST',
      headers: { origin, 'x-gurach-request': '1' },
      data: { username, password },
    })
    if (response.status() !== 429) return response
    const payload = await response.json().catch(() => null) as { error?: { code?: unknown } } | null
    const setCookie = response.headersArray()
      .filter((header) => header.name.toLowerCase() === 'set-cookie')
      .map((header) => header.value)
      .join('\n')
    const delay = boundaryLoginDelayMs({
      retryAfter: response.headers()['retry-after'],
      errorCode: payload?.error?.code,
      sessionCookiePresent: /(?:^|\n)__Host-gurach_session=/.test(setCookie),
      attempt,
    })
    await sleep(delay)
  }
}

export default async function globalSetup(config: FullConfig) {
  const baseURL = process.env.PROD22_BASE_URL ?? config.projects[0]?.use?.baseURL
  if (!baseURL) throw new Error('PROD22_BASE_URL is required')
  const stateDir = process.env.PROD22_STATE_DIR
  if (!stateDir) throw new Error('PROD22_STATE_DIR is required')
  const origin = new URL(baseURL).origin
  await mkdir(stateDir, { recursive: true, mode: 0o700 })
  const accounts: Record<string, { id: string; username: string; displayName: string; role: string; mfaEnabled: boolean }> = {}

  for (const [role, envPrefix] of roles) {
    const account: AccountSeed = {
      username: process.env[`PROD22_${envPrefix}_USERNAME`] ?? '',
      password: process.env[`PROD22_${envPrefix}_PASSWORD`] ?? '',
      mfaSecret: process.env[`PROD22_${envPrefix}_MFA_SECRET`] || undefined,
    }
    if (!account.username || !account.password) throw new Error(`Missing synthetic ${role} credentials`)
    const context = await request.newContext({ baseURL })
    guardApiRequest(context)
    try {
      const login = await loginWithBoundaryRetry(context, origin, account.username, account.password)
      if (login.status() !== 200) throw new Error(`Synthetic ${role} login failed with status ${login.status()}`)
      let loginBody: Record<string, unknown> = await login.json().catch(() => ({}))
      if (loginBody.mfaRequired === true) {
        if (!account.mfaSecret) throw new Error(`Synthetic ${role} requires MFA but no test MFA secret was configured`)
        const challengeToken = loginBody.challengeToken
        if (typeof challengeToken !== 'string') throw new Error('MFA challenge token is missing')
        const verify = await context.post('/api/auth/mfa/verify', {
          headers: { origin, 'x-gurach-request': '1' },
          data: { challengeToken, code: totpCode(account.mfaSecret) },
        })
        if (verify.status() !== 200) throw new Error(`Synthetic ${role} MFA verification failed with status ${verify.status()}`)
        loginBody = await verify.json().catch(() => ({}))
      }
      const me = await context.get('/api/auth/me')
      if (!me.ok()) throw new Error(`Synthetic ${role} session check failed with status ${me.status()}`)
      const session = await me.json() as { user: { id: string; username: string; displayName: string; role: string; mfaEnabled?: boolean } }
      const mfaInitiallyEnabled = Boolean(session.user.mfaEnabled)
      accounts[role] = {
        id: session.user.id,
        username: session.user.username,
        displayName: session.user.displayName,
        role: session.user.role,
        mfaEnabled: mfaInitiallyEnabled,
      }
      await context.storageState({ path: path.join(stateDir, `${role}.json`) })
      if (role === 'admin') {
        // PROD-08 contract: on an updated stack the synthetic administrator
        // enrolls a real TOTP factor through the public authenticated flow.
        // Base snapshots without these endpoints return 404 and stay on the
        // legacy profile; the moderation test then uses no confirmation token.
        if (!accounts[role].mfaEnabled) {
          const setup = await context.post('/api/auth/mfa/setup', {
            headers: { origin, 'x-gurach-request': '1' },
            data: { password: account.password },
          })
          if (setup.status() === 200) {
            const setupBody = await setup.json() as { secret?: string }
            if (typeof setupBody.secret !== 'string') throw new Error('MFA setup did not return a secret')
            const enableStep = Math.floor(Date.now() / 30_000)
            const enable = await context.post('/api/auth/mfa/enable', {
              headers: { origin, 'x-gurach-request': '1' },
              data: { code: totpCode(setupBody.secret, enableStep * 30_000 + 1000) },
            })
            if (enable.status() !== 200) throw new Error(`Synthetic admin MFA enable failed with status ${enable.status()}`)
            const enabled = await enable.json() as { mfaEnabled?: boolean; recoveryCodes?: string[] }
            if (enabled.mfaEnabled !== true || !Array.isArray(enabled.recoveryCodes) || enabled.recoveryCodes.length !== 10) {
              throw new Error('Synthetic admin MFA enable returned an invalid result')
            }
            // Exercise the real second-factor login challenge with the fresh
            // recovery code and persist the resulting session for UI moderation.
            const challengeContext = await request.newContext({ baseURL })
            guardApiRequest(challengeContext)
            try {
              const challengeLogin = await loginWithBoundaryRetry(challengeContext, origin, account.username, account.password)
              if (challengeLogin.status() !== 200) throw new Error(`Synthetic admin MFA login failed with status ${challengeLogin.status()}`)
              const challengeBody = await challengeLogin.json() as { mfaRequired?: boolean; challengeToken?: string }
              if (challengeBody.mfaRequired !== true || typeof challengeBody.challengeToken !== 'string') {
                throw new Error('Synthetic admin login did not request the MFA challenge')
              }
              const verify = await challengeContext.post('/api/auth/mfa/verify', {
                headers: { origin, 'x-gurach-request': '1' },
                data: { challengeToken: challengeBody.challengeToken, code: enabled.recoveryCodes[0] },
              })
              if (verify.status() !== 200) throw new Error(`Synthetic admin MFA verify failed with status ${verify.status()}`)
              const verifiedMe = await challengeContext.get('/api/auth/me')
              if (!verifiedMe.ok()) throw new Error('Synthetic admin MFA session check failed')
              await challengeContext.storageState({ path: path.join(stateDir, 'admin.json') })
            } finally {
              await challengeContext.dispose()
            }
            await writeFile(path.join(stateDir, 'admin-mfa.json'), `${JSON.stringify({
              secret: setupBody.secret,
              recoveryCodes: enabled.recoveryCodes.slice(1),
              lastStep: enableStep,
            }, null, 2)}\n`, { mode: 0o600 })
            accounts[role].mfaEnabled = true
          } else if (setup.status() !== 404) {
            throw new Error(`Unexpected MFA setup status ${setup.status()} for synthetic admin`)
          }
        }
        if (mfaInitiallyEnabled && account.mfaSecret) {
          await writeFile(path.join(stateDir, 'admin-mfa.json'), `${JSON.stringify({ secret: account.mfaSecret }, null, 2)}\n`, { mode: 0o600 })
        }
      }
    } finally {
      await context.dispose()
    }
  }
  await writeFile(path.join(stateDir, 'accounts.json'), `${JSON.stringify(accounts, null, 2)}\n`, { mode: 0o600 })
}
