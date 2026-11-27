'use client'
import { useText } from '@/i18n/LocaleProvider'

import Favorite from '@mui/icons-material/Favorite'
import FavoriteBorder from '@mui/icons-material/FavoriteBorder'
import { IconButton, MenuItem, Tooltip } from '@mui/material'
import { useRouter } from 'next/navigation'
import { useViewer } from '@/features/auth/ViewerProvider'
import { useFavorites } from './FavoritesProvider'

export function FavoriteButton({ trackId, name, onMenuAction }: { trackId: string; name: string; onMenuAction?: () => void }) {
  const lt = useText()

  const { user, error } = useViewer()
  const { ids, pending, loading, toggle } = useFavorites()
  const router = useRouter()
  const favorite = ids.has(trackId)
  const label = !user ? lt('signInToAddToFavorites') : favorite ? lt('removeFromFavorites') : lt('addToFavorites')
  const disabled = loading || error || pending.has(trackId)

  function activate() {
    onMenuAction?.()
    if (!user) router.push(`/login?returnTo=${encodeURIComponent(window.location.pathname + window.location.search + window.location.hash)}`)
    else void toggle(trackId)
  }

  if (onMenuAction) return <MenuItem disabled={disabled} onClick={activate}>{label}</MenuItem>

  return <Tooltip title={label}>
    <span><IconButton size="small" color={favorite ? 'primary' : 'default'}
      disabled={disabled} aria-label={`${label}: ${name}`} aria-pressed={favorite} onClick={activate}>
      {favorite ? <Favorite fontSize="small" /> : <FavoriteBorder fontSize="small" />}
    </IconButton></span>
  </Tooltip>
}
