'use client'
import { useText, useMessage } from '@/i18n/LocaleProvider'
import { message as localMessage } from '@/i18n/messages'
import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { PageHeader } from '@/components/ui/PageHeader'
import { PlayerArtwork } from '@/features/player/PlayerArtwork'
import { Alert, Box, Button, Paper, Stack, TextField, Typography } from '@mui/material'
import { useViewer } from '@/features/auth/ViewerProvider'
import { useQueue } from '@/features/queue/hooks'
import { createOccurrence } from '@/features/queue/commands'
import { usePlayerTransport } from '@/features/player/PlayerProvider'
import type { components } from '@/lib/api/schema'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { ActionFeedback } from '@/components/ui/ActionFeedback'
import { useQueueAction } from '@/features/queue/useQueueAction'
import type { QueueEntry } from '@/features/queue/types'
import type { TrackListItem } from '@/features/tracks/types'
import { PlaylistTrackPicker } from './PlaylistTrackPicker'
type View = components['schemas']['PlaylistView']
type List = components['schemas']['PlaylistList']
type EditorState = { dirty: boolean; busy: boolean }
const PLAYLIST_CAPACITY = 100
const idleEditor: EditorState = { dirty: false, busy: false }

class PlaylistRequestError extends Error {
  constructor(readonly status: number) {
    super(localMessage(status === 409
      ? 'thePlaylistHasChangedRefreshThePageBeforeSaving'
      : 'couldNotCompleteTheActionRefreshThePageAnd'))
  }
}
async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(`/api/playlists${path}`, { method, cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'X-Gurach-Request': '1' }, body: body === undefined ? undefined : JSON.stringify(body) })
  if (!response.ok) throw new PlaylistRequestError(response.status)
  return response.json()
}

function Editor({ initial, identity, available = true, switching = false, onStateChange, onSaved }: {
  initial: View
  identity?: string
  available?: boolean
  switching?: boolean
  onStateChange?: (state: EditorState) => void
  onSaved?: (view: View) => void
}) {
  const lt = useText()
  const { isConfirmed } = useViewer()
  const shared = identity === undefined
  const [view, setView] = useState(initial)
  const [name, setName] = useState(initial.name)
  const [draft, setDraft] = useState(initial.entries)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [reloadOpen, setReloadOpen] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)
  const [link, setLink] = useState('')
  const queue = useQueue()
  const { selectEntry } = usePlayerTransport()
  const queueAction = useQueueAction()
  const [confirmation, setConfirmation] = useState<{ entries: QueueEntry[]; replace: boolean; unavailable: number; revision: number } | null>(null)
  const [success, setSuccess] = useState('')
  const [feedbackTarget, setFeedbackTarget] = useState<'save' | 'sharing' | 'queue'>('save')
  const tracksChanged = draft.length !== view.entries.length
    || draft.some((entry, index) => entry.trackId !== view.entries[index]?.trackId)
  const dirty = tracksChanged || name !== view.name
  const busy = working || switching || !available
  const remaining = Math.max(0, PLAYLIST_CAPACITY - draft.length)

  useEffect(() => {
    onStateChange?.({ dirty, busy: working })
  }, [dirty, working, onStateChange])

  function applySaved(saved: View) {
    setView(saved)
    setName(saved.name)
    setDraft(saved.entries)
    setConflict(false)
    onSaved?.(saved)
  }

  function reportError(cause: unknown) {
    if (cause instanceof PlaylistRequestError && cause.status === 409) setConflict(true)
    setError(cause instanceof Error ? cause.message : String(cause))
  }

  function begin(target: typeof feedbackTarget) {
    setWorking(true)
    setError('')
    setSuccess('')
    setFeedbackTarget(target)
    queueAction.reset()
  }

  async function save() {
    if (busy || conflict || !identity || !isConfirmed(identity) || draft.length > PLAYLIST_CAPACITY || !name.trim()) return
    begin('save')
    try {
      const saved = await api<View>(`/${view.id}`, 'PUT', {
        name,
        trackIds: draft.map((entry) => entry.trackId),
        expectedRevision: view.revision,
      })
      if (isConfirmed(identity)) {
        applySaved(saved)
        setSuccess(localMessage('playlistSaved'))
      }
    } catch (cause) {
      if (isConfirmed(identity)) reportError(cause)
    } finally { setWorking(false) }
  }

  async function reload() {
    if (busy || !identity || !isConfirmed(identity)) return
    setReloadOpen(false)
    begin('save')
    try {
      const latest = await api<View>(`/${view.id}`)
      if (isConfirmed(identity)) {
        applySaved(latest)
        setLink('')
      }
    } catch (cause) {
      if (isConfirmed(identity)) reportError(cause)
    } finally { setWorking(false) }
  }

  async function sharing(visibility: 'private' | 'link') {
    if (busy || conflict || !identity || !isConfirmed(identity)) return
    begin('sharing')
    try {
      const result = await api<components['schemas']['PlaylistLink']>(`/${view.id}/sharing`, 'PUT', { visibility, expectedRevision: view.revision })
      if (isConfirmed(identity)) {
        setView((previous) => ({ ...previous, visibility, revision: result.revision }))
        setLink(result.token ? `${location.origin}/playlists/shared/${result.token}` : '')
        setSuccess(localMessage(visibility === 'link' ? 'playlistLinkCreated' : 'playlistLinkRevoked'))
      }
    } catch (cause) {
      if (isConfirmed(identity)) reportError(cause)
    } finally { setWorking(false) }
  }

  async function enqueue(replace: boolean) {
    setError(''); setSuccess(''); setFeedbackTarget('queue'); queueAction.reset()
    const entries = view.entries.flatMap(({ track }) => track?.audio ? [createOccurrence(track)] : [])
    const unavailable = view.entries.length - entries.length
    if (entries.length > 100 || (!replace && queue.canonical.entries.length + entries.length > 100)) { setError(localMessage('theQueueLimitIsFreeUpSpaceTheList')); return }
    if (!entries.length) { setError(localMessage('noAvailableTracks')); return }
    if (unavailable || replace) {
      setConfirmation({ entries, replace, unavailable, revision: queue.canonical.revision })
      return
    }
    await sendToQueue(entries, replace)
  }
  async function sendToQueue(entries: QueueEntry[], replace: boolean, revision?: number) {
    setWorking(true)
    try {
      if (!await queueAction.run({ type: replace ? 'replace' : 'append', entries }, localMessage('queueUpdated'), revision)) return
      setConfirmation(null)
      const first = entries.find(e => e.track?.audio)
      if (replace && first) selectEntry(first.entryId)
    } finally { setWorking(false) }
  }
  function move(index: number, delta: number) {
    setDraft((previous) => {
      const next = [...previous]
      ;[next[index], next[index + delta]] = [next[index + delta], next[index]]
      return next
    })
  }
  function addTrack(track: TrackListItem) {
    if (busy || !track.audio) return
    setDraft((previous) => previous.length < PLAYLIST_CAPACITY
      ? [...previous, { trackId: track._id, track }]
      : previous)
  }

  function importQueue() {
    if (busy || queue.status !== 'ready' || queue.canonical.entries.length > PLAYLIST_CAPACITY) return
    setDraft(queue.canonical.entries.map((entry) => ({
      trackId: entry.trackId,
      track: entry.availability === 'playable' ? entry.track : null,
    })))
  }

  return <Paper variant="outlined" sx={{ p: { xs: 2, md: 3 }, borderRadius: 'var(--wae-radius-panel)' }}><Stack spacing={3} aria-busy={busy}>
    {shared ? <PageHeader title={name} /> : <TextField label={lt('title')} value={name} disabled={busy} onChange={e => setName(e.target.value)} slotProps={{ htmlInput: { maxLength: 200 } }} />}
    <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center', gap: 1.5 }}>
      <Typography color="text.secondary">{view.visibility === 'private' ? lt('private') : lt('anyoneWithTheLink')} · {draft.length}/{PLAYLIST_CAPACITY}</Typography>
      <Typography aria-live="polite" variant="body2" color="text.secondary">
        {!shared && dirty ? lt('playlistUnsaved') : ''}
      </Typography>
    </Stack>
    {!shared && <>
      <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', gap: 1 }}>
        <Button variant="outlined" disabled={busy || !remaining} onClick={() => setPickerOpen(true)}>{lt('playlistBrowseTracks')}</Button>
        <Button variant="outlined" disabled={busy || queue.status !== 'ready' || queue.canonical.entries.length > PLAYLIST_CAPACITY} onClick={importQueue}>{lt('useTracksFromQueue')}</Button>
        <Button variant="contained" disabled={busy || conflict || !name.trim() || draft.length > PLAYLIST_CAPACITY} onClick={() => void save()}>{lt('saveTitleAndOrder')}</Button>
      </Stack>
      {!remaining && <Typography variant="body2" color="text.secondary">{lt('playlistTrackLimit')}</Typography>}
      {pickerOpen && <PlaylistTrackPicker open={available} remaining={remaining} onAdd={addTrack} onClose={() => setPickerOpen(false)} />}
      {conflict && <Button disabled={busy} onClick={() => dirty ? setReloadOpen(true) : void reload()}>{lt('playlistReload')}</Button>}
      <DiscardDraft open={available && reloadOpen} onClose={() => setReloadOpen(false)} onConfirm={() => void reload()} />
      {feedbackTarget === 'save' && <ActionFeedback error={error} success={success} />}
    </>}
    <Stack spacing={0}>
    {draft.map(({ trackId, track }, index) => (
      <Box key={`${trackId}-${index}`} sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', borderBottom: '1px solid', borderColor: 'divider', py: 1.5, gap: 1 }}>
        <Box sx={{ width: 44, height: 44, overflow: 'hidden', borderRadius: 'var(--wae-radius-artwork)', flexShrink: 0 }}><PlayerArtwork picture={track?.picture} name="" size={44} loading="lazy" /></Box>
        <Box sx={{ minWidth: 0, flex: '1 1 160px', overflowWrap: 'anywhere' }}>
          <Typography sx={{ fontWeight: 500 }}>{index + 1}. {track?.name ?? lt('unavailableTrack')}</Typography>
          {track && <Typography variant="body2" color="text.secondary">
            {track.artist || lt('unknownArtist')}{!track.audio && ` · ${lt('unavailableTrack')}`}
          </Typography>}
        </Box>
        {!shared && <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', gap: .5 }}>
          <Button disabled={busy || index === 0} aria-label={lt('moveUp', { p0: index + 1 })} onClick={() => move(index, -1)}>↑</Button>
          <Button disabled={busy || index === draft.length - 1} aria-label={lt('moveDown', { p0: index + 1 })} onClick={() => move(index, 1)}>↓</Button>
          <Button disabled={busy} onClick={() => setDraft((previous) => previous.filter((_, i) => i !== index))}>{lt('delete')}</Button>
        </Stack>}
      </Box>
    ))}
    </Stack>
    {!shared && <>
      <Stack spacing={1} sx={{ pt: 2, borderTop: '1px solid', borderColor: 'divider' }}>
        <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', gap: 1 }}><Button disabled={busy || conflict} onClick={() => void sharing('link')}>{lt('createRenewLink')}</Button><Button disabled={busy || conflict} onClick={() => void sharing('private')}>{lt('revokeLink')}</Button></Stack>
        {link && <TextField label={lt('readOnlyLink')} value={link} slotProps={{ htmlInput: { readOnly: true } }} />}
        {feedbackTarget === 'sharing' && <ActionFeedback error={error} success={success} />}
      </Stack>
    </>}
    <Stack spacing={1} sx={{ pt: 2, borderTop: '1px solid', borderColor: 'divider' }}>
      <Typography variant="caption">{lt('theSavedListWillBeSentToTheQueue')}</Typography>
      <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', gap: 1 }}>
        <Button variant={shared ? 'contained' : 'outlined'} disabled={busy || queue.status !== 'ready' || !draft.length || tracksChanged || conflict} onClick={() => void enqueue(true)}>{lt('play238')}</Button>
        <Button disabled={busy || queue.status !== 'ready' || !draft.length || tracksChanged || conflict} onClick={() => void enqueue(false)}>{lt('addToQueue')}</Button>
      </Stack>
      {!confirmation && <ActionFeedback {...queueAction.feedback} />}
      {feedbackTarget === 'queue' && <ActionFeedback error={error} />}
    </Stack>
    <ConfirmDialog open={available && Boolean(confirmation)} title={lt(confirmation?.replace ? 'replaceTheCurrentQueueWithThisPlaylist' : 'addToQueue')}
      confirmLabel={lt('confirm')} busy={busy} disabled={queue.status !== 'ready'} destructive={confirmation?.replace}
      onClose={() => setConfirmation(null)} onConfirm={() => { if (confirmation) void sendToQueue(confirmation.entries, confirmation.replace, confirmation.revision) }}>
      {Boolean(confirmation?.unavailable) && <Typography>{lt('unavailableTracksSkipThemAndSendTheRemainingTracks', { p0: confirmation?.unavailable ?? 0 })}</Typography>}
      {confirmation?.replace && <Typography>{lt('replaceTheCurrentQueueWithThisPlaylist')}</Typography>}
      <ActionFeedback {...queueAction.feedback} />
    </ConfirmDialog>
  </Stack></Paper>

}
function DiscardDraft({ open, onClose, onConfirm }: { open: boolean; onClose: () => void; onConfirm: () => void }) {
  const lt = useText()
  return (
    <ConfirmDialog open={open} title={lt('playlistDiscardTitle')} confirmLabel={lt('playlistDiscardAction')}
      destructive onClose={onClose} onConfirm={onConfirm}>
      <Typography>{lt('playlistDiscardDescription')}</Typography>
    </ConfirmDialog>
  )
}

type LibraryAction = { type: 'open'; id: string } | { type: 'create'; name: string } | { type: 'navigate'; href: string }

function Library({ identity, confirmed }: { identity: string; confirmed: boolean }) {
  const resolve = useMessage()
  const lt = useText()
  const router = useRouter()
  const { isConfirmed } = useViewer()
  const [items, setItems] = useState<List['items']>([])
  const [selected, setSelected] = useState<View | null>(null)
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [editor, setEditor] = useState<EditorState>(idleEditor)
  const [pendingAction, setPendingAction] = useState<LibraryAction | null>(null)

  useEffect(() => {
    if (!confirmed || loaded) return
    let active = true
    api<List>('').then((data) => {
      if (active && isConfirmed(identity)) { setItems(data.items); setLoaded(true) }
    }).catch((cause) => { if (active && isConfirmed(identity)) setError(String(cause)) })
    return () => { active = false }
  }, [confirmed, identity, isConfirmed, loaded])

  useEffect(() => {
    if (!editor.dirty) return
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    const confirmNavigation = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null
      if (!(link instanceof HTMLAnchorElement) || (link.target && link.target !== '_self') || link.hasAttribute('download')) return
      const url = new URL(link.href)
      if (url.protocol !== location.protocol || url.origin !== location.origin) return
      if (url.pathname === location.pathname && url.search === location.search) return
      event.preventDefault()
      if (!editor.busy && !busy) setPendingAction({ type: 'navigate', href: url.href })
    }
    window.addEventListener('beforeunload', beforeUnload)
    document.addEventListener('click', confirmNavigation, true)
    return () => {
      window.removeEventListener('beforeunload', beforeUnload)
      document.removeEventListener('click', confirmNavigation, true)
    }
  }, [editor.dirty, editor.busy, busy])

  async function perform(action: LibraryAction) {
    if (!isConfirmed(identity) || busy || editor.busy) return
    setPendingAction(null)
    if (action.type === 'navigate') {
      router.push(action.href)
      return
    }
    setBusy(true)
    setError('')
    try {
      const view = action.type === 'open'
        ? await api<View>(`/${action.id}`)
        : await api<View>('', 'POST', { name: action.name, trackIds: [] })
      if (!isConfirmed(identity)) return
      if (action.type === 'create') {
        setItems((previous) => [{ id: view.id, name: view.name }, ...previous])
        setName('')
      }
      setSelected(view)
      setEditor(idleEditor)
    } catch (cause) {
      if (isConfirmed(identity)) setError(String(cause))
    } finally { setBusy(false) }
  }

  function requestAction(action: LibraryAction) {
    if (editor.dirty) setPendingAction(action)
    else void perform(action)
  }

  function updateName(view: View) {
    setItems((previous) => previous.map((item) => item.id === view.id ? { ...item, name: view.name } : item))
  }

  return <Box hidden={!confirmed}>
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: '280px minmax(0, 1fr)' }, gap: 4, alignItems: 'start' }}>
      <Stack spacing={2} sx={{ minWidth: 0 }}>
        <TextField label={lt('newPlaylistTitle')} value={name} disabled={busy || editor.busy} onChange={e => setName(e.target.value)} slotProps={{ htmlInput: { maxLength: 200 } }} />
        <Button variant="contained" disabled={busy || editor.busy || !name.trim()} onClick={() => requestAction({ type: 'create', name })}>{lt('createPrivatePlaylist')}</Button>
        {!loaded && !error && <Typography role="status">{lt('playlistLoading')}</Typography>}
        {loaded && !items.length && <Typography color="text.secondary">{lt('playlistsEmpty')}</Typography>}
        {items.map(item => <Button key={item.id} disabled={busy || editor.busy} aria-pressed={selected?.id === item.id}
          sx={{ justifyContent: 'flex-start', overflowWrap: 'anywhere', bgcolor: selected?.id === item.id ? 'action.selected' : undefined }}
          onClick={() => { if (item.id !== selected?.id) requestAction({ type: 'open', id: item.id }) }}>{item.name}</Button>)}
      </Stack>
      <Box sx={{ minWidth: 0 }}>{selected && (
        <Editor key={selected.id} initial={selected} identity={identity} available={confirmed} switching={busy} onStateChange={setEditor} onSaved={updateName} />
      )}</Box>
    </Box>
    {error && <Alert severity="error" sx={{ mt: 2 }}>{resolve(error)}</Alert>}
    <DiscardDraft open={confirmed && pendingAction !== null} onClose={() => setPendingAction(null)}
      onConfirm={() => { if (pendingAction) void perform(pendingAction) }} />
  </Box>
}

export function Playlists() {
  const lt = useText()
  const { user, confirmed } = useViewer()
  return <>
    <PageHeader title={lt('myPlaylists')} />
    {!confirmed && <Typography>{lt('checkingSession')}</Typography>}
    {user
      ? <Library key={user.id} identity={user.id} confirmed={confirmed} />
      : confirmed && <Box sx={{ display: 'flex', justifyContent: 'flex-start' }}><Button component={Link} href="/login?returnTo=/playlists">{lt('signIn')}</Button></Box>}
  </>
}
export function SharedPlaylist({ token }: { token: string }) {
  const lt = useText()

  const [view, setView] = useState<View | null>(null), [failed, setFailed] = useState(false)
  useEffect(() => { let active = true; api<View>(`/shared/${encodeURIComponent(token)}`).then(data => { if (active) setView(data) }).catch(() => { if (active) setFailed(true) }); return () => { active = false } }, [token])
  if (failed) return <Alert severity="error">{lt('playlistUnavailableTheLinkMayHaveBeenRevoked')}</Alert>
  return view ? <Editor initial={view} /> : <Typography>{lt('loading162')}</Typography>
}
