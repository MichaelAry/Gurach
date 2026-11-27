'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, TextField, Typography } from '@mui/material'
import { useMessage, useText } from '@/i18n/LocaleProvider'
import { useTrackPages } from '@/features/tracks/hooks/useTrackPages'
import type { TrackListItem, TrackListPage } from '@/features/tracks/types'

const emptyPage: TrackListPage = { items: [], nextCursor: null }

export function PlaylistTrackPicker({ open, remaining, onAdd, onClose }: {
  open: boolean
  remaining: number
  onAdd: (track: TrackListItem) => void
  onClose: () => void
}) {
  const lt = useText()
  const resolve = useMessage()
  const title = useId()
  const searchRef = useRef<HTMLInputElement>(null)
  const [input, setInput] = useState('')
  const [query, setQuery] = useState('')
  const normalized = input.normalize('NFC').trim()
  const { tracks, nextCursor, loading, error, loadMore } = useTrackPages(emptyPage, query)
  const waiting = normalized !== query

  useEffect(() => {
    if (!waiting) return
    const timer = window.setTimeout(() => setQuery(normalized), 300)
    return () => window.clearTimeout(timer)
  }, [normalized, waiting])

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm" aria-labelledby={title}
      slotProps={{ transition: { onEntered: () => searchRef.current?.focus() } }}>
      <DialogTitle id={title}>{lt('playlistBrowseTracks')}</DialogTitle>
      <DialogContent>
        <Stack spacing={1.5} sx={{ pt: 1 }}>
          <TextField
            autoFocus inputRef={searchRef} fullWidth type="search" value={input}
            label={lt('searchByTitleOrArtist')}
            onChange={(event) => setInput(event.target.value)}
            slotProps={{ htmlInput: { maxLength: 200 } }}
          />
          <Typography role="status" variant="body2" color="text.secondary">
            {remaining ? lt('playlistRemainingTracks', { count: remaining }) : lt('playlistTrackLimit')}
          </Typography>
          {normalized && (waiting || loading) && <Typography role="status">{lt('loadingTracks')}</Typography>}
          {normalized && !waiting && (
            <>
              {tracks.map((track) => (
                <Stack key={track._id} direction="row" sx={{ alignItems: 'center', gap: 1, py: 0.5 }}>
                  <Box sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
                    <Typography>{track.name}</Typography>
                    <Typography variant="body2" color="text.secondary">
                      {track.artist || lt('unknownArtist')}
                      {!track.audio && ` · ${lt('unavailableTrack')}`}
                    </Typography>
                  </Box>
                  <Button
                    disabled={!remaining || !track.audio}
                    aria-label={lt('playlistAddNamedTrack', { name: track.name })}
                    onClick={() => onAdd(track)}
                  >
                    {lt('addTrack')}
                  </Button>
                </Stack>
              ))}
              {!loading && !error && !tracks.length && <Typography>{lt('noResultsForYourSearch')}</Typography>}
              {error && <Typography role="alert" color="error">{resolve(error)}</Typography>}
              {(nextCursor || error) && (
                <Button disabled={loading} onClick={loadMore}>{lt(error ? 'tryAgain' : 'loadMore')}</Button>
              )}
            </>
          )}
        </Stack>
      </DialogContent>
      <DialogActions><Button onClick={onClose}>{lt('close')}</Button></DialogActions>
    </Dialog>
  )
}
