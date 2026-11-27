'use client'
import { useText, useTranslations } from '@/i18n/LocaleProvider'
import type { components } from '@/lib/api/schema'
import { useViewer } from '@/features/auth/ViewerProvider'
import { useFavorites } from '@/features/favorites/FavoritesProvider'
import { useListenRevision } from '@/features/tracks/components/ListenCountsProvider'
import { usePlayerProgress, usePlayerTransport } from '@/features/player/PlayerProvider'
import { useOpenQueue } from '@/features/queue/components/QueuePanelProvider'
import { Box, Button, LinearProgress, Paper, Stack, Typography } from '@mui/material'
import Link from 'next/link'
import { PlayerArtwork } from '@/features/player/PlayerArtwork'
import { typeRoles } from '@/theme/tokens'
import { Fragment, type ReactNode } from 'react'
import { ActivityFeed } from './ActivityFeed'
import { BlockState } from './BlockState'
import { MusicRows, Section } from './MusicSection'
import { useHomeBlock } from './useHomeBlock'

function Discovery() {
  const t = useTranslations('home')
  const listenRevision = useListenRevision()
  const { revision } = useFavorites()
  const block = useHomeBlock<components['schemas']['HomeDiscoveryResponse']>(
    '/api/home/discovery',
    `${listenRevision}:${revision}`,
  )
  return (
    <Section title={t('forYou')}>
      <BlockState {...block} />
      {block.data && (
        <>
          <Typography variant="body2" color="text.secondary">
            {t(
              block.data.basis === 'artists'
                ? 'discoveryArtists'
                : block.data.basis === 'no-signal'
                  ? 'discoveryNoSignal'
                  : 'discoveryNoMatches',
            )}
          </Typography>
          <MusicRows tracks={block.data.items} />
          {!block.data.items.length && <Link href="/tracks">{t('catalog')}</Link>}
        </>
      )}
    </Section>
  )
}

function ContinueListeningProgress() {
  const t = useTranslations('home')
  const { currentTime, duration } = usePlayerProgress()
  return (
    <LinearProgress
      aria-label={t('playbackProgress')}
      variant="determinate"
      value={duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0}
      sx={{ gridArea: 'progress', borderRadius: 1 }}
    />
  )
}

function ContinueListening() {
  const t = useTranslations('home')
  const lt = useText()
  const { current, pending, playing, toggle } = usePlayerTransport()
  if (!current) return null

  return (
    <Paper
      component="section"
      aria-labelledby="continue-listening-heading"
      variant="outlined"
      sx={{
        p: { xs: 1.5, sm: 2 },
        display: 'grid',
        gap: { xs: 1.5, sm: 2 },
        alignItems: 'center',
        gridTemplateAreas: {
          xs: '"track" "progress" "play"',
          sm: '"track play" "progress play"',
        },
        gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'minmax(0, 1fr) auto' },
      }}
    >
      <Stack direction="row" spacing={1.5} sx={{ gridArea: 'track', alignItems: 'center', minWidth: 0 }}>
        <Box sx={{ width: { xs: 48, sm: 64 }, aspectRatio: '1', flexShrink: 0, overflow: 'hidden', borderRadius: 'var(--wae-radius-artwork)' }}>
          <PlayerArtwork picture={current.picture} name="" size={48} />
        </Box>
        <Box sx={{ minWidth: 0 }}>
          <Typography component="h2" variant="body2" id="continue-listening-heading" color="text.secondary">
            {t('continue')}
          </Typography>
          <Typography
            component={Link}
            href={`/tracks/${current._id}`}
            title={current.name}
            noWrap
            sx={{ display: 'block', color: 'text.primary', fontWeight: 600 }}
          >
            {current.name}
          </Typography>
          <Typography variant="body2" color="text.secondary" noWrap title={current.artist ?? undefined}>
            {current.artist || lt('unknownArtist')}
          </Typography>
        </Box>
      </Stack>
      <ContinueListeningProgress />
      <Button variant="contained" disabled={pending} onClick={toggle} sx={{ gridArea: 'play' }}>
        {playing ? t('pause') : t('resume')}
      </Button>
    </Paper>
  )
}

export default function HomePage({ releases }: { releases: ReactNode }) {
  const t = useTranslations('home')
  const { user, confirmed } = useViewer()
  const { current, pending } = usePlayerTransport()
  const guest = confirmed && !user
  const emptyMessage = guest ? 'tagline' : confirmed && !pending ? 'continueEmpty' : null
  const openQueue = useOpenQueue()

  return (
    <Stack data-home-page sx={{ minWidth: 0, gap: { xs: 2.5, md: 4 } }}>
      <Stack spacing={1.5}>
        <Box component="header">
          <Typography component="h1" sx={typeRoles.page}>
            {t('hero')}
          </Typography>
          {!current && emptyMessage && (
            <Typography color="text.secondary" sx={{ mt: 0.5 }}>
              {t(emptyMessage)}
            </Typography>
          )}
        </Box>
        <ContinueListening />
        <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', gap: 0.5 }}>
          <Button component={Link} href="/tracks" variant={current ? 'outlined' : 'contained'}>
            {t('catalog')}
          </Button>
          <Button component={Link} href="/favorites">{t('favorites')}</Button>
          <Button onClick={openQueue}>{t('queue')}</Button>
          <Button component={Link} href="/upload" sx={{ color: 'text.secondary' }}>
            {t('upload')}
          </Button>
        </Stack>
      </Stack>
      {releases}
      {confirmed && user && (
        <Fragment key={user.id}>
          <Discovery />
          <ActivityFeed identity={user.id} />
        </Fragment>
      )}
      {guest && (
        <Typography variant="body2" color="text.secondary">
          {t('guestDescription')} <Link href="/login">{t('signIn')}</Link>
        </Typography>
      )}
    </Stack>
  )
}
