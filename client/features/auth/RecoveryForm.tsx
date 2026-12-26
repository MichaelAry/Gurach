'use client'
import { useState, type FormEvent } from 'react'
import Link from 'next/link'
import { Alert, Button, Card, Stack, TextField, Typography } from '@mui/material'
import { useMessage, useText } from '@/i18n/LocaleProvider'
import { message as localMessage, type UiKey } from '@/i18n/messages'
import { formatApiError, readApiError } from '@/lib/api/error'

const headers = { 'content-type': 'application/json', 'X-Gurach-Request': '1' }

export function RecoveryForm() {
  const lt = useText()
  const resolve = useMessage()
  const [pending, setPending] = useState(false)
  const [requestUsername, setRequestUsername] = useState('')
  const [resetToken, setResetToken] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [verifyToken, setVerifyToken] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  async function post(path: string, body: Record<string, string>, success: UiKey) {
    if (pending) return
    setPending(true)
    setError(null)
    setNotice(null)
    try {
      const response = await fetch(path, { method: 'POST', headers, body: JSON.stringify(body) })
      if (!response.ok) {
        const payload = await readApiError(response)
        throw new Error(formatApiError(payload?.error ?? null, response.status === 429 ? localMessage('tooManyAttemptsTryAgainInAMinute') : localMessage('couldNotCompleteSecurityAction')))
      }
      setNotice(localMessage(success))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : localMessage('couldNotCompleteSecurityAction'))
    } finally { setPending(false) }
  }

  function requestReset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void post('/api/auth/recovery/request', { username: requestUsername }, 'recoveryRequestAccepted')
  }

  function resetPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void post('/api/auth/recovery/reset', { token: resetToken.trim(), password: newPassword }, 'recoveryResetSuccess')
  }

  function verifyChannel(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void post('/api/auth/recovery/verify', { token: verifyToken.trim() }, 'recoveryVerifySuccess')
  }

  return <Card sx={{ p: 3, maxWidth: 520, width: '100%' }}>
    <Stack spacing={3}>
      <Typography component="h1" sx={{ fontSize: { xs: 32, sm: 36, md: 40 }, lineHeight: 1.12, letterSpacing: '-.03em', fontWeight: 500 }}>{lt('recoveryTitle')}</Typography>
      {error && <Alert severity="error">{resolve(error)}</Alert>}
      {notice && <Alert severity="success">{resolve(notice)}</Alert>}

      <Stack component="form" aria-label={lt('recoveryRequestHeading')} onSubmit={requestReset} spacing={1.5}>
        <Typography component="h2" variant="h6">{lt('recoveryRequestHeading')}</Typography>
        <Typography variant="body2" color="text.secondary">{lt('recoveryRequestDescription')}</Typography>
        <TextField label={lt('username')} autoComplete="username" value={requestUsername} onChange={(e) => setRequestUsername(e.target.value)} required disabled={pending} slotProps={{ htmlInput: { maxLength: 32 } }} />
        <Button type="submit" variant="contained" disabled={pending}>{lt('requestResetLink')}</Button>
      </Stack>

      <Stack component="form" aria-label={lt('recoveryResetHeading')} onSubmit={resetPassword} spacing={1.5}>
        <Typography component="h2" variant="h6">{lt('recoveryResetHeading')}</Typography>
        <TextField label={lt('recoveryToken')} value={resetToken} onChange={(e) => setResetToken(e.target.value)} required disabled={pending} slotProps={{ htmlInput: { maxLength: 43, autoComplete: 'off' } }} />
        <TextField label={lt('newPassword')} type="password" autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} required disabled={pending} />
        <Button type="submit" variant="outlined" disabled={pending}>{lt('resetPassword')}</Button>
      </Stack>

      <Stack component="form" aria-label={lt('recoveryVerifyHeading')} onSubmit={verifyChannel} spacing={1.5}>
        <Typography component="h2" variant="h6">{lt('recoveryVerifyHeading')}</Typography>
        <TextField label={lt('recoveryToken')} value={verifyToken} onChange={(e) => setVerifyToken(e.target.value)} required disabled={pending} slotProps={{ htmlInput: { maxLength: 43, autoComplete: 'off' } }} />
        <Button type="submit" variant="outlined" disabled={pending}>{lt('verifyRecoveryChannel')}</Button>
      </Stack>

      <Button component={Link} href="/login">{lt('backToSignIn')}</Button>
    </Stack>
  </Card>
}
