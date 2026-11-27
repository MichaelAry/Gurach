'use client'
import { useText } from '@/i18n/LocaleProvider'
import { IconButton, Stack, Tooltip } from '@mui/material'
import AddToQueue from '@mui/icons-material/AddToQueue'
import type { TrackListItem } from '@/features/tracks/types'
import { ActionFeedback } from '@/components/ui/ActionFeedback'
import { useAppendTrack } from '../useQueueAction'

export function QueueTrackActions({ track }: { track: TrackListItem }) {
  const lt = useText()

  const { add, disabled, feedback } = useAppendTrack(track)
  return <Stack direction="row" spacing={0}>
    <Tooltip title={lt('addToQueue')}><span><IconButton size="small" disabled={disabled} aria-label={lt('addToQueue293', { p0: track.name })} onClick={add}><AddToQueue fontSize="small" /></IconButton></span></Tooltip>
    <ActionFeedback {...feedback} />
  </Stack>
}
