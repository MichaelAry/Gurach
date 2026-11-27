'use client'

import FileDownloadOutlined from '@mui/icons-material/FileDownloadOutlined'
import { IconButton, MenuItem } from '@mui/material'
import { useText } from '@/i18n/LocaleProvider'
import type { TrackListItem } from '../types'

export function DownloadTrackButton({ track, onMenuAction }: { track: Pick<TrackListItem, '_id' | 'audio'>; onMenuAction?: () => void }) {
  const lt = useText()
  if (!track.audio) return null

  const href = `/api/tracks/${encodeURIComponent(track._id)}/download`
  const label = lt('downloadTrack')
  if (onMenuAction) return <MenuItem component="a" href={href} download onClick={onMenuAction}>{label}</MenuItem>

  return (
    <IconButton component="a" href={href} download aria-label={label} title={label} size="small">
      <FileDownloadOutlined fontSize="small" />
    </IconButton>
  )
}
