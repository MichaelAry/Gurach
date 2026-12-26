'use client'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import Link from 'next/link'
import { Alert, Box, Button, Paper, Stack, TextField, Typography } from '@mui/material'
import { useLocale, useMessage, useText } from '@/i18n/LocaleProvider'
import { formatDate, message as localMessage } from '@/i18n/messages'
import { formatApiError, readApiError } from '@/lib/api/error'
import { typeRoles } from '@/theme/tokens'
import { useViewer } from '@/features/auth/ViewerProvider'

interface SessionItem { id: string; createdAt: string; expiresAt: string; current: boolean }

const jsonHeaders = () => ({ 'content-type': 'application/json', 'X-Gurach-Request': '1' })
const mutationHeaders = () => ({ 'X-Gurach-Request': '1' })

async function requestJson(input: string, init?: RequestInit): Promise<Response> {
  return fetch(input, init)
}


async function fetchSessions(): Promise<SessionItem[]> {
  const response = await requestJson('/api/auth/sessions', { cache: 'no-store' })
  if (!response.ok) throw new Error(formatApiError((await readApiError(response))?.error ?? null, localMessage('couldNotCompleteSecurityAction')))
  const result: unknown = await response.json()
  if (!result || typeof result !== 'object' || !('sessions' in result) || !Array.isArray(result.sessions)) {
    throw new Error(localMessage('couldNotCompleteSecurityAction'))
  }
  return result.sessions as SessionItem[]
}

export function AccountSecurity() {
  const lt = useText()
  const resolve = useMessage()
  const { locale } = useLocale()
  const { user, refresh } = useViewer()
  const [mfaEnabled, setMfaEnabled] = useState(() => user?.mfaEnabled === true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  const [setupPassword, setSetupPassword] = useState('')
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string } | null>(null)
  const [enableCode, setEnableCode] = useState('')
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null)

  const [rotatePassword, setRotatePassword] = useState('')
  const [rotateCode, setRotateCode] = useState('')
  const [disablePassword, setDisablePassword] = useState('')
  const [disableCode, setDisableCode] = useState('')

  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [changeCode, setChangeCode] = useState('')

  const [channelEmail, setChannelEmail] = useState('')
  const [channelPassword, setChannelPassword] = useState('')
  const [channelCode, setChannelCode] = useState('')

  const [sessions, setSessions] = useState<SessionItem[]>([])
  const [sessionsLoading, setSessionsLoading] = useState(true)
  const [sessionsError, setSessionsError] = useState<string | null>(null)

  const loadSessions = useCallback(async () => {
    setSessionsError(null)
    setSessionsLoading(true)
    try {
      setSessions(await fetchSessions())
    } catch (cause) {
      setSessionsError(cause instanceof Error ? cause.message : localMessage('couldNotCompleteSecurityAction'))
    } finally {
      setSessionsLoading(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    fetchSessions().then((rows) => {
      if (active) setSessions(rows)
    }).catch((cause: unknown) => {
      if (active) setSessionsError(cause instanceof Error ? cause.message : localMessage('couldNotCompleteSecurityAction'))
    }).finally(() => {
      if (active) setSessionsLoading(false)
    })
    return () => { active = false }
  }, [user?.id])

  function markSessionChange() {
    window.dispatchEvent(new Event('gurach:session'))
    refresh()
  }

  async function run(action: () => Promise<void>) {
    if (pending) return
    setPending(true)
    setError(null)
    setNotice(null)
    try { await action() }
    catch (cause) { setError(cause instanceof Error ? cause.message : localMessage('couldNotCompleteSecurityAction')) }
    finally { setPending(false) }
  }

  function handleError(response: Response, fallbackKey: Parameters<typeof localMessage>[0]) {
    return readApiError(response).then((payload) => { throw new Error(formatApiError(payload?.error ?? null, localMessage(fallbackKey))) })
  }

  function startSetup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void run(async () => {
      const response = await requestJson('/api/auth/mfa/setup', {
        method: 'POST', headers: jsonHeaders(), body: JSON.stringify({ password: setupPassword }),
      })
      if (!response.ok) await handleError(response, 'couldNotCompleteSecurityAction')
      const result: unknown = await response.json()
      if (!result || typeof result !== 'object' || !('secret' in result) || typeof result.secret !== 'string'
        || !('otpauthUri' in result) || typeof result.otpauthUri !== 'string') {
        throw new Error(localMessage('couldNotCompleteSecurityAction'))
      }
      setSetup({ secret: result.secret, otpauthUri: result.otpauthUri })
      setSetupPassword('')
    })
  }

  function confirmSetup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void run(async () => {
      const response = await requestJson('/api/auth/mfa/enable', {
        method: 'POST', headers: jsonHeaders(), body: JSON.stringify({ code: enableCode.trim() }),
      })
      if (!response.ok) await handleError(response, 'couldNotCompleteSecurityAction')
      const result: unknown = await response.json()
      if (!result || typeof result !== 'object' || !('recoveryCodes' in result) || !Array.isArray(result.recoveryCodes)) {
        throw new Error(localMessage('couldNotCompleteSecurityAction'))
      }
      setRecoveryCodes(result.recoveryCodes as string[])
      setMfaEnabled(true)
      setSetup(null)
      setEnableCode('')
      setNotice(localMessage('mfaEnabledSuccess'))
      markSessionChange()
    })
  }

  function rotateCodes(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void run(async () => {
      const response = await requestJson('/api/auth/mfa/recovery-codes', {
        method: 'POST', headers: jsonHeaders(), body: JSON.stringify({ password: rotatePassword, code: rotateCode.trim() }),
      })
      if (!response.ok) await handleError(response, 'couldNotCompleteSecurityAction')
      const result: unknown = await response.json()
      if (!result || typeof result !== 'object' || !('recoveryCodes' in result) || !Array.isArray(result.recoveryCodes)) {
        throw new Error(localMessage('couldNotCompleteSecurityAction'))
      }
      setRecoveryCodes(result.recoveryCodes as string[])
      setRotatePassword('')
      setRotateCode('')
      setNotice(localMessage('recoveryCodesRegenerated'))
    })
  }

  function disable(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void run(async () => {
      const response = await requestJson('/api/auth/mfa/disable', {
        method: 'POST', headers: jsonHeaders(), body: JSON.stringify({ password: disablePassword, code: disableCode.trim() }),
      })
      if (!response.ok) await handleError(response, 'couldNotCompleteSecurityAction')
      setMfaEnabled(false)
      setRecoveryCodes(null)
      setDisablePassword('')
      setDisableCode('')
      setNotice(localMessage('mfaDisabledSuccess'))
      markSessionChange()
      await loadSessions()
    })
  }

  function changePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void run(async () => {
      const body = { currentPassword, newPassword, ...(changeCode.trim() ? { code: changeCode.trim() } : {}) }
      const response = await requestJson('/api/auth/password', {
        method: 'POST', headers: jsonHeaders(), body: JSON.stringify(body),
      })
      if (!response.ok) await handleError(response, 'couldNotCompleteSecurityAction')
      window.dispatchEvent(new Event('gurach:session'))
      window.location.replace('/login?returnTo=/account')
    })
  }

  function requestChannel(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void run(async () => {
      const body = { email: channelEmail, password: channelPassword, ...(channelCode.trim() ? { mfaCode: channelCode.trim() } : {}) }
      const response = await requestJson('/api/auth/recovery/channel', {
        method: 'POST', headers: jsonHeaders(), body: JSON.stringify(body),
      })
      if (!response.ok) await handleError(response, 'couldNotCompleteSecurityAction')
      setChannelPassword('')
      setChannelCode('')
      setNotice(localMessage('recoveryChannelRequested'))
    })
  }

  function revokeSession(id: string, current: boolean) {
    void run(async () => {
      const response = await requestJson(`/api/auth/sessions/${encodeURIComponent(id)}`, {
        method: 'DELETE', headers: mutationHeaders(),
      })
      if (!response.ok) await handleError(response, 'couldNotCompleteSecurityAction')
      if (current) {
        window.dispatchEvent(new Event('gurach:session'))
        window.location.replace('/login')
        return
      }
      setNotice(localMessage('revokeSessionSuccess'))
      await loadSessions()
    })
  }

  function logoutAll() {
    void run(async () => {
      const response = await requestJson('/api/auth/logout-all', { method: 'POST', headers: mutationHeaders() })
      if (!response.ok) await handleError(response, 'couldNotCompleteSecurityAction')
      window.dispatchEvent(new Event('gurach:session'))
      window.location.replace('/tracks')
    })
  }

  return <Paper component="section" aria-labelledby="account-security" variant="outlined" sx={{ py: 3, border: 0, borderTop: '1px solid', borderColor: 'divider', borderRadius: 0, bgcolor: 'transparent' }}>
    <Stack spacing={3}>
      <Box>
        <Typography id="account-security" component="h2" sx={typeRoles.section}>{lt('security')}</Typography>
        <Typography variant="body2" color="text.secondary">{lt('sessionsDescription')}</Typography>
      </Box>
      {error && <Alert severity="error">{resolve(error)}</Alert>}
      {notice && <Alert severity="success">{resolve(notice)}</Alert>}

      <Stack component="div" spacing={2}>
        <Typography component="h3" variant="h6">{lt('mfaStatus')}</Typography>
        <Typography variant="body2">{mfaEnabled ? lt('mfaEnabled') : lt('mfaNotEnabled')}</Typography>
        {!mfaEnabled && <Typography variant="body2" color="text.secondary">{lt('mfaRecommendedForOperators')}</Typography>}
        {recoveryCodes && <Alert severity="warning">
          <Stack spacing={1}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>{lt('recoveryCodesTitle')}</Typography>
            <Typography variant="body2">{lt('recoveryCodesInstructions')}</Typography>
            <Box component="ul" sx={{ m: 0, pl: 2, fontFamily: 'monospace' }}>
              {recoveryCodes.map((value) => <li key={value}>{value}</li>)}
            </Box>
          </Stack>
        </Alert>}

        {!mfaEnabled && !setup && <Stack component="form" aria-label={lt('setUpMfa')} onSubmit={startSetup} spacing={1.5} sx={{ maxWidth: 420 }}>
          <TextField label={lt('password')} type="password" autoComplete="current-password" value={setupPassword} onChange={(e) => setSetupPassword(e.target.value)} required disabled={pending} />
          <Button type="submit" variant="contained" disabled={pending}>{lt('setUpMfa')}</Button>
        </Stack>}

        {!mfaEnabled && setup && <Stack spacing={1.5} sx={{ maxWidth: 520 }}>
          <Typography variant="body2">{lt('mfaSecretInstructions')}</Typography>
          <Typography variant="body2">{lt('mfaSecretLabel')} <Box component="code">{setup.secret}</Box></Typography>
          <Stack component="form" aria-label={lt('confirmMfa')} onSubmit={confirmSetup} spacing={1.5}>
            <TextField label={lt('mfaCode')} autoComplete="one-time-code" value={enableCode} onChange={(e) => setEnableCode(e.target.value)} required disabled={pending} slotProps={{ htmlInput: { maxLength: 64 } }} />
            <Stack direction="row" spacing={1}>
              <Button type="submit" variant="contained" disabled={pending}>{lt('confirmMfa')}</Button>
              <Button onClick={() => { setSetup(null); setEnableCode(''); setError(null) }} disabled={pending}>{lt('cancel')}</Button>
            </Stack>
          </Stack>
        </Stack>}

        {mfaEnabled && <Stack spacing={2}>
          <Stack component="form" aria-label={lt('regenerateRecoveryCodes')} onSubmit={rotateCodes} spacing={1.5} sx={{ maxWidth: 420 }}>
            <Typography component="h4" variant="subtitle1">{lt('regenerateRecoveryCodes')}</Typography>
            <TextField label={lt('password')} type="password" autoComplete="current-password" value={rotatePassword} onChange={(e) => setRotatePassword(e.target.value)} required disabled={pending} />
            <TextField label={lt('mfaCode')} autoComplete="one-time-code" value={rotateCode} onChange={(e) => setRotateCode(e.target.value)} required disabled={pending} slotProps={{ htmlInput: { maxLength: 64 } }} />
            <Button type="submit" variant="outlined" disabled={pending}>{lt('regenerateRecoveryCodes')}</Button>
          </Stack>
          <Stack component="form" aria-label={lt('disableMfa')} onSubmit={disable} spacing={1.5} sx={{ maxWidth: 420 }}>
            <Typography component="h4" variant="subtitle1">{lt('disableMfa')}</Typography>
            <TextField label={lt('password')} type="password" autoComplete="current-password" value={disablePassword} onChange={(e) => setDisablePassword(e.target.value)} required disabled={pending} />
            <TextField label={lt('mfaCode')} autoComplete="one-time-code" value={disableCode} onChange={(e) => setDisableCode(e.target.value)} required disabled={pending} slotProps={{ htmlInput: { maxLength: 64 } }} />
            <Button type="submit" color="warning" variant="outlined" disabled={pending}>{lt('disableMfa')}</Button>
          </Stack>
        </Stack>}
      </Stack>

      <Stack component="form" aria-label={lt('changePassword')} onSubmit={changePassword} spacing={1.5} sx={{ maxWidth: 420 }}>
        <Typography component="h3" variant="h6">{lt('changePassword')}</Typography>
        <TextField label={lt('currentPassword')} type="password" autoComplete="current-password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} required disabled={pending} />
        <TextField label={lt('newPassword')} type="password" autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} required disabled={pending} />
        {mfaEnabled && <TextField label={lt('mfaCode')} helperText={lt('enterIfMfaEnabled')} autoComplete="one-time-code" value={changeCode} onChange={(e) => setChangeCode(e.target.value)} required disabled={pending} slotProps={{ htmlInput: { maxLength: 64 } }} />}
        <Button type="submit" variant="outlined" disabled={pending}>{lt('changePassword')}</Button>
        <Typography variant="body2" color="text.secondary">{lt('passwordChangedSignInAgain')}</Typography>
      </Stack>

      <Stack spacing={1.5}>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
          <Typography component="h3" variant="h6">{lt('sessions')}</Typography>
          <Button size="small" onClick={() => void loadSessions()} disabled={sessionsLoading}>{lt('tryAgain')}</Button>
        </Stack>
        {sessionsError && <Alert severity="error">{resolve(sessionsError)}</Alert>}
        {sessionsLoading && !sessions.length && <Typography role="status" variant="body2" color="text.secondary">{lt('loadingSessions')}</Typography>}
        {!sessionsLoading && !sessions.length && !sessionsError && <Typography variant="body2" color="text.secondary">{lt('noActiveSessions')}</Typography>}
        {sessions.map((session) => <Stack key={session.id} direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
          <Typography variant="body2">
            {formatDate(locale, session.createdAt)}{session.current ? ` · ${lt('currentSession')}` : ''}
          </Typography>
          <Button size="small" color="warning" disabled={pending} onClick={() => revokeSession(session.id, session.current)}>{lt('revokeSession')}</Button>
        </Stack>)}
        <Button color="warning" variant="outlined" disabled={pending} onClick={logoutAll} sx={{ alignSelf: 'flex-start' }}>{lt('signOutEverywhere')}</Button>
      </Stack>

      <Stack component="form" aria-label={lt('recoveryChannel')} onSubmit={requestChannel} spacing={1.5} sx={{ maxWidth: 420 }}>
        <Typography component="h3" variant="h6">{lt('recoveryChannel')}</Typography>
        <Typography variant="body2" color="text.secondary">{lt('recoveryChannelDescription')}</Typography>
        <TextField label={lt('recoveryEmail')} type="email" autoComplete="email" value={channelEmail} onChange={(e) => setChannelEmail(e.target.value)} required disabled={pending} slotProps={{ htmlInput: { maxLength: 254 } }} />
        <TextField label={lt('password')} type="password" autoComplete="current-password" value={channelPassword} onChange={(e) => setChannelPassword(e.target.value)} required disabled={pending} />
        {mfaEnabled && <TextField label={lt('mfaCode')} autoComplete="one-time-code" value={channelCode} onChange={(e) => setChannelCode(e.target.value)} required disabled={pending} slotProps={{ htmlInput: { maxLength: 64 } }} />}
        <Button type="submit" variant="outlined" disabled={pending}>{lt('requestRecoveryChannel')}</Button>
      </Stack>

      <Button component={Link} href="/recovery" variant="text" sx={{ alignSelf: 'flex-start' }}>{lt('forgotPassword')}</Button>
    </Stack>
  </Paper>
}
