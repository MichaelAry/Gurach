'use client'
import { useText, useMessage } from '@/i18n/LocaleProvider'
import { message as localMessage } from '@/i18n/messages'
import { useState, type FormEvent } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { Alert, Button, Card, Stack, TextField, Typography } from '@mui/material'
import Link from 'next/link'
import { safeReturnPath } from './return-path'

function isMfaChallenge(value: unknown): value is { mfaRequired: true; challengeToken: string } {
  return typeof value === 'object' && value !== null && 'mfaRequired' in value && value.mfaRequired === true
    && 'challengeToken' in value && typeof value.challengeToken === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value.challengeToken)
}

export function LoginForm() {
  const resolve = useMessage()

  const lt = useText()

  const router = useRouter()
  const params = useSearchParams()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [challengeToken, setChallengeToken] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  function finishLogin() {
    window.dispatchEvent(new Event('gurach:session'))
    setPassword('')
    setCode('')
    setChallengeToken(null)
    router.replace(safeReturnPath(params.get('returnTo')))
    router.refresh()
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    setPending(true)
    setError(null)
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST', headers: { 'content-type': 'application/json', 'X-Gurach-Request': '1' },
        body: JSON.stringify({ username, password }),
      })
      if (!response.ok) {
        setError(response.status === 401 ? localMessage('incorrectUsernameOrPassword') : response.status === 403 ? localMessage('signInIsNotAllowedFromThisAddress') : response.status === 429 ? localMessage('tooManyAttemptsTryAgainInAMinute') : localMessage('couldNotSignInTryAgainLater'))
        return
      }
      const result: unknown = await response.json().catch(() => null)
      if (isMfaChallenge(result)) {
        setPassword('')
        setChallengeToken(result.challengeToken)
        return
      }
      if (!result || typeof result !== 'object' || !('user' in result)) {
        setError(localMessage('couldNotSignInTryAgainLater'))
        return
      }
      finishLogin()
    } catch { setError(localMessage('couldNotReachTheServerCheckYourConnection')) }
    finally { setPending(false) }
  }

  async function verifyMfa(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending || !challengeToken) return
    setPending(true)
    setError(null)
    try {
      const response = await fetch('/api/auth/mfa/verify', {
        method: 'POST', headers: { 'content-type': 'application/json', 'X-Gurach-Request': '1' },
        body: JSON.stringify({ challengeToken, code: code.trim() }),
      })
      if (!response.ok) {
        setError(response.status === 429 ? localMessage('tooManyAttemptsTryAgainInAMinute') : localMessage('invalidVerificationCode'))
        return
      }
      finishLogin()
    } catch { setError(localMessage('couldNotReachTheServerCheckYourConnection')) }
    finally { setPending(false) }
  }

  return <Card sx={{ p: 3, maxWidth: 460, width: '100%' }}>
    {challengeToken ? (
      <Stack component="form" onSubmit={verifyMfa} spacing={2}>
        <Typography component="h1" sx={{ fontSize: { xs: 32, sm: 36, md: 40 }, lineHeight: 1.12, letterSpacing: '-.03em', fontWeight: 500 }}>{lt('twoFactorVerification')}</Typography>
        <Typography variant="body2" color="text.secondary">{lt('enterTwoFactorCode')}</Typography>
        <TextField label={lt('twoFactorCode')} autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} required disabled={pending} slotProps={{ htmlInput: { maxLength: 64, autoCapitalize: 'characters' } }} />
        {error && <Alert severity="error">{resolve(error)}</Alert>}
        <Button type="submit" variant="contained" disabled={pending}>{pending ? lt('verifying') : lt('verifyCode')}</Button>
        <Button onClick={() => { setChallengeToken(null); setCode(''); setError(null) }} disabled={pending}>{lt('backToSignIn')}</Button>
      </Stack>
    ) : (
      <Stack component="form" onSubmit={submit} spacing={2}>
        <Typography component="h1" sx={{ fontSize: { xs: 32, sm: 36, md: 40 }, lineHeight: 1.12, letterSpacing: '-.03em', fontWeight: 500 }}>{lt('signIn115')}</Typography>
        {params.get('registered') === '1' && <Alert severity="success">{lt('accountCreatedSignInWithYourUsernameAndPassword')}</Alert>}
        <TextField label={lt('username')} autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required disabled={pending} slotProps={{ htmlInput: { maxLength: 32 } }} />
        <TextField label={lt('password')} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required disabled={pending} />
        {error && <Alert severity="error">{resolve(error)}</Alert>}
        <Button type="submit" variant="contained" disabled={pending}>{pending ? lt('signingIn') : lt('signIn')}</Button>
        <Button component={Link} href="/recovery">{lt('forgotPassword')}</Button>
        <Button component={Link} href="/register">{lt('createAnAccount118')}</Button>
        <Button component={Link} href="/tracks">{lt('backToTracks119')}</Button>
      </Stack>
    )}
  </Card>
}
