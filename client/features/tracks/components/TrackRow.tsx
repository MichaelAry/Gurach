'use client'

import { memo, useId, useState } from 'react'
import { Box, Card, Checkbox, IconButton, Menu, MenuItem, Stack, Typography } from '@mui/material'
import MoreHoriz from '@mui/icons-material/MoreHoriz'
import Link from 'next/link'
import { FavoriteButton } from '@/features/favorites/FavoriteButton'
import { usePlayerTransport } from '@/components/player/PlayerProvider'
import { PlayerArtwork } from '@/features/player/PlayerArtwork'
import { useAppendTrack } from '@/features/queue/useQueueAction'
import { ActionFeedback } from '@/components/ui/ActionFeedback'
import { useLocale, useText } from '@/i18n/LocaleProvider'
import { activeItemStyles, density } from '@/theme/tokens'
import { CurrentTrackLabel } from '@/features/player/CurrentTrackLabel'
import type { TrackListItem } from '../types'
import { useListenCount } from './ListenCountsProvider'
import { formatListens } from '../utils/formatListens'
import { PlayButton } from './PlayButton'
import { DownloadTrackButton } from './DownloadTrackButton'

interface TrackRowProps {
  track: TrackListItem
  selectionEnabled?: boolean
  selected?: boolean
  onSelectionChange?: (trackId: string, selected: boolean) => void
}

export const TrackRow = memo(function TrackRow({ track, selectionEnabled = false, selected = false, onSelectionChange }: TrackRowProps) {
  const lt = useText()
  const { locale } = useLocale()
  const { current, playing } = usePlayerTransport()
  const isCurrent = current?._id === track._id
  const listens = useListenCount(track._id, track.listens)
  const { add, disabled, feedback } = useAppendTrack(track)
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null)
  const menuId = useId()
  const triggerId = useId()
  const secondary = isCurrent ? 'var(--wae-textSecondaryStrong)' : 'text.secondary'

  function closeMenu() {
    setAnchor(null)
  }

  return (
    <Card
      aria-current={isCurrent ? 'true' : undefined}
      sx={{
        position: 'relative',
        px: { xs: 0.5, sm: 1.5 },
        py: density.rowPaddingY,
        minHeight: density.rowMinHeight,
        border: 0, borderBottom: '1px solid', borderColor: 'divider', borderRadius: 0,
        transition: 'background-color 160ms ease',
        '&:hover .track-row-secondary': { color: 'var(--wae-textSecondaryStrong)' },
        ...(isCurrent ? activeItemStyles : { bgcolor: 'transparent', '&:hover': { bgcolor: 'action.hover' } }),
      }}
    >
      <Stack direction="row" sx={{ alignItems: 'center', gap: { xs: 0.5, sm: 1.5 } }}>
        <Box sx={{ position: 'relative', zIndex: 1, flexShrink: 0, '& .MuiIconButton-root': { width: 44, height: 44 } }}>
          <PlayButton track={track} />
        </Box>
        {selectionEnabled && (
          <Checkbox
            size="small"
            checked={selected}
            disabled={!track.audio}
            onChange={(event) => onSelectionChange?.(track._id, event.target.checked)}
            slotProps={{ input: { 'aria-label': lt('select335', { p0: track.name }) } }}
            sx={{ position: 'relative', zIndex: 1, flexShrink: 0, width: 44, height: 44 }}
          />
        )}
        <Box sx={{
          display: { xs: selectionEnabled ? 'none' : 'block', sm: 'block' },
          width: { xs: 36, sm: 48 }, height: { xs: 36, sm: 48 },
          flexShrink: 0, borderRadius: 'var(--wae-radius-artwork)', overflow: 'hidden',
        }}>
          <PlayerArtwork picture={track.picture} name="" size={48} loading="lazy" />
        </Box>

        <Box sx={{
          display: 'grid', flex: 1, minWidth: 0, alignItems: 'center',
          gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'minmax(0, 2fr) minmax(0, 1fr) auto' },
          columnGap: 2,
        }}>
          <Stack sx={{ minWidth: 0 }}>
            <Typography
              component={Link}
              href={`/tracks/${track._id}`}
              noWrap
              sx={{
                color: 'text.primary', textDecoration: 'none', fontWeight: isCurrent ? 600 : 400,
                '&::after': { content: '""', position: 'absolute', inset: 0 },
                '&:focus-visible': {
                  outline: 'none',
                  '&::after': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: -2 },
                },
              }}
            >
              {track.name}
            </Typography>
            {isCurrent && <CurrentTrackLabel playing={playing} />}
          </Stack>
          <Typography className="track-row-secondary" noWrap sx={{ color: secondary }}>
            {track.artist ?? '—'}
          </Typography>
          <Typography className="track-row-secondary" sx={{ color: secondary, fontSize: '0.85rem', fontVariantNumeric: 'tabular-nums' }}>
            {formatListens(listens, locale)}
          </Typography>
        </Box>

        <IconButton
          id={triggerId}
          aria-label={lt('moreActions', { p0: track.name })}
          aria-haspopup="menu"
          aria-expanded={Boolean(anchor)}
          aria-controls={anchor ? menuId : undefined}
          onClick={(event) => setAnchor(event.currentTarget)}
          sx={{ position: 'relative', zIndex: 1, flexShrink: 0, width: 44, height: 44 }}
        >
          <MoreHoriz />
        </IconButton>
      </Stack>
      <Menu
        anchorEl={anchor}
        open={Boolean(anchor)}
        onClose={closeMenu}
        variant="menu"
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        slotProps={{ list: { id: menuId, 'aria-labelledby': triggerId } }}
      >
        <FavoriteButton trackId={track._id} name={track.name} onMenuAction={closeMenu} />
        <DownloadTrackButton track={track} onMenuAction={closeMenu} />
        <MenuItem disabled={disabled} onClick={() => { closeMenu(); add() }}>
          {lt('addToQueue')}
        </MenuItem>
      </Menu>
      <ActionFeedback {...feedback} />
    </Card>
  )
})
