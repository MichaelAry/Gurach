'use client'
import { useState, type FormEvent } from 'react'
import Link from 'next/link'
import {
  Alert, Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle,
  Paper, Stack, TextField, Typography,
} from '@mui/material'
import { useMessage, useText } from '@/i18n/LocaleProvider'
import { message as localMessage } from '@/i18n/messages'
import { formatApiError, readApiError } from '@/lib/api/error'
import { typeRoles } from '@/theme/tokens'
import { useViewer } from '@/features/auth/ViewerProvider'

const mutationHeaders = { 'content-type': 'application/json', 'X-Gurach-Request': '1' }

export function TrackModeration({ trackId, trackName }: { trackId: string; trackName: string }) {
  const lt = useText()
  const resolve = useMessage()
  const { user } = useViewer()
  const [reason, setReason] = useState('')
  const [open, setOpen] = useState(false)
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)

  if (!user || user.role !== 'admin') return null

  if (!user.mfaEnabled) {
    return <Paper component="section" aria-labelledby="track-moderation" variant="outlined" sx={{ p: 3, borderColor: 'divider', borderRadius: 0, bgcolor: 'transparent' }}>
      <Stack spacing={2} sx={{ alignItems: 'flex-start' }}>
        <Typography id="track-moderation" component="h2" sx={typeRoles.section}>{lt('moderation')}</Typography>
        <Typography variant="body2" color="text.secondary">{lt('moderationMfaRequired')}</Typography>
        <Button component={Link} href="/account" variant="outlined">{lt('myAccount')}</Button>
      </Stack>
    </Paper>
  }

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    setPending(true)
    setError(null)
    try {
      const confirmation = await fetch('/api/auth/confirm', {
        method: 'POST', headers: mutationHeaders,
        body: JSON.stringify({ password, code: code.trim() }),
      })
      if (!confirmation.ok) {
        if (confirmation.status === 401) throw new Error(localMessage('moderationConfirmationFailed'))
        const payload = await readApiError(confirmation)
        throw new Error(formatApiError(payload?.error ?? null, localMessage('moderationConfirmationFailed')))
      }
      const confirmationResult: unknown = await confirmation.json()
      if (!confirmationResult || typeof confirmationResult !== 'object' || !('confirmationToken' in confirmationResult)
        || typeof confirmationResult.confirmationToken !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(confirmationResult.confirmationToken)) {
        throw new Error(localMessage('moderationConfirmationFailed'))
      }
      const response = await fetch(`/api/tracks/${encodeURIComponent(trackId)}/unpublish`, {
        method: 'POST', headers: mutationHeaders,
        body: JSON.stringify({ reason: reason.trim(), confirmationToken: confirmationResult.confirmationToken }),
      })
      if (!response.ok) {
        const payload = await readApiError(response)
        throw new Error(formatApiError(payload?.error ?? null, localMessage('moderationFailed')))
      }
      setOpen(false)
      setReason('')
      setPassword('')
      setCode('')
      setSuccess(true)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : localMessage('moderationFailed'))
    } finally {
      setPending(false)
    }
  }

  return <Paper component="section" aria-labelledby="track-moderation" variant="outlined" sx={{ p: 3, borderColor: 'divider', borderRadius: 0, bgcolor: 'transparent' }}>
    <Stack spacing={2} sx={{ alignItems: 'flex-start' }}>
      <Typography id="track-moderation" component="h2" sx={typeRoles.section}>{lt('moderation')}</Typography>
      {success && <Alert severity="success">{lt('moderationSuccess')}</Alert>}
      <TextField
        label={lt('moderationReason')} value={reason} onChange={(event) => setReason(event.target.value)}
        required disabled={pending} sx={{ width: '100%', maxWidth: 520 }}
        slotProps={{ htmlInput: { maxLength: 2000 } }}
      />
      <Button variant="outlined" color="warning" disabled={pending || !reason.trim()} onClick={() => { setError(null); setOpen(true) }}>
        {lt('unpublishTrack')}
      </Button>
    </Stack>
    <Dialog open={open} onClose={() => { if (!pending) setOpen(false) }} fullWidth maxWidth="xs" aria-labelledby="moderation-confirm-title">
      <Stack component="form" aria-label={lt('moderationConfirmTitle')} onSubmit={confirm}>
        <DialogTitle id="moderation-confirm-title">{lt('moderationConfirmTitle')}</DialogTitle>
        <DialogContent>
          <Stack spacing={2}>
            <DialogContentText>{lt('moderationConfirmDescription', { trackName })}</DialogContentText>
            <TextField label={lt('password')} type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required disabled={pending} />
            <TextField label={lt('mfaCode')} autoComplete="one-time-code" value={code} onChange={(event) => setCode(event.target.value)} required disabled={pending} slotProps={{ htmlInput: { maxLength: 64 } }} />
            {error && <Alert severity="error">{resolve(error)}</Alert>}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)} disabled={pending}>{lt('cancel')}</Button>
          <Button type="submit" variant="contained" color="warning" disabled={pending}>{pending ? lt('verifying') : lt('moderationConfirmAction')}</Button>
        </DialogActions>
      </Stack>
    </Dialog>
  </Paper>
}
