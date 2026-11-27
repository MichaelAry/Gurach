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
import { useEffect, useState } from 'react'
import { ActivityFeed } from './ActivityFeed'
import { BlockState } from './BlockState'
import { MusicRows, Section } from './MusicSection'
import { useHomeBlock } from './useHomeBlock'

type HomeReleasesPage = components['schemas']['HomeReleasesPage']
type ReleasesBlock = ReturnType<typeof useHomeBlock<HomeReleasesPage>>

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

function Releases({ block }: { block: ReleasesBlock }) {
  const t = useTranslations('home')
  const [cursor, setCursor] = useState<string | null>(null)
  const [page, setPage] = useState<HomeReleasesPage>({ items: [], nextCursor: null })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!cursor) return
    const controller = new AbortController()
    fetch(`/api/home/releases?cursor=${encodeURIComponent(cursor)}`, {
      signal: controller.signal,
      cache: 'no-store',
    })
      .then(async (response): Promise<HomeReleasesPage> => {
        if (!response.ok) throw new Error()
        return response.json()
      })
      .then((data) => {
        if (controller.signal.aborted) return
        setPage((old) => ({
          items: [
            ...new Map([...old.items, ...data.items].map((track) => [track._id, track])).values(),
          ],
          nextCursor: data.nextCursor,
        }))
        setLoading(false)
      })
      .catch(() => {
        if (controller.signal.aborted) return
        setError(true)
        setLoading(false)
      })
    return () => controller.abort()
  }, [cursor, attempt])
  const tracks = [
    ...new Map(
      [...(block.data?.items ?? []), ...page.items].map((track) => [track._id, track]),
    ).values(),
  ]
  const next = cursor ? page.nextCursor : block.data?.nextCursor
  return (
    <Section title={t('releases')} href="/tracks">
      <BlockState {...block} />
      <MusicRows tracks={tracks} />
      {block.data?.items.length === 0 && (
        <Typography color="text.secondary">{t('releasesEmpty')}</Typography>
      )}
      <BlockState
        loading={loading}
        error={error}
        retry={() => {
          setError(false)
          setLoading(true)
          setAttempt((value) => value + 1)
        }}
      />
      {next && !error && (
        <Button
          disabled={loading}
          onClick={() => {
            setLoading(true)
            setCursor(next)
          }}
        >
          {t('more')}
        </Button>
      )}
    </Section>
  )
}
export default function HomePage() {
  const lt = useText()

  const viewer = useViewer()
  if (viewer.loading)
    return (
      <Box sx={{ width: '100%', p: 3 }}>
        <LinearProgress aria-label={lt('loadingHomePage')} />
      </Box>
    )
  return <HomeContent />
}

function HomeContent() {
  const t = useTranslations('home')
  const { user, confirmed } = useViewer()
  const { current, pending } = usePlayerTransport()
  const releases = useHomeBlock<HomeReleasesPage>('/api/home/releases')
  const openQueue = useOpenQueue()

  return (
    <Stack data-home-page sx={{ minWidth: 0, gap: { xs: 2.5, md: 4 } }}>
      <Stack spacing={1.5}>
        <Box component="header">
          <Typography component="h1" sx={typeRoles.page}>
            {t('hero')}
          </Typography>
          {!current && (!user || !pending) && (
            <Typography color="text.secondary" sx={{ mt: 0.5 }}>
              {t(user ? 'continueEmpty' : 'tagline')}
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
      <Releases block={releases} />
      {confirmed && user && <Discovery />}
      {confirmed && user && <ActivityFeed key={user.id} />}
      {!user && (
        <Typography variant="body2" color="text.secondary">
          {t('guestDescription')} <Link href="/login">{t('signIn')}</Link>
        </Typography>
      )}
    </Stack>
  )
}
