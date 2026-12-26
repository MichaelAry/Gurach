import { LocalizedText } from '@/i18n/LocalizedText'
import { LocaleMetadata } from '@/i18n/LocaleMetadata'
import { FavoriteButton } from '@/features/favorites/FavoriteButton'
import { Box, Stack, Typography } from '@mui/material'
import { PlayerArtwork } from '@/features/player/PlayerArtwork'
import { typeRoles } from '@/theme/tokens'
import { notFound } from 'next/navigation'

import { getTrack } from '@/features/tracks/api/getTrack'
import { CommentsSection } from '@/features/comments/components/CommentsSection'
import { ListenCount } from '@/features/tracks/components/ListenCount'
import { PlayTrackButton } from '@/features/tracks/components/PlayTrackButton'
import { DownloadTrackButton } from '@/features/tracks/components/DownloadTrackButton'
import { FindingHeading, FindingProvenance, MusicFinding } from '@/features/music-findings/MusicFinding'
import '@/features/music-findings/music-finding.css'
import { QueueTrackActions } from '@/features/queue/components/QueueTrackActions'
import { ParasiteDock } from '@/features/interface-parasite/ParasiteHabitat'
import { TrackModeration } from '@/features/tracks/components/TrackModeration'

interface TrackPageProps {
  params: Promise<{ id: string }>
}

export default async function TrackPage({ params }: TrackPageProps) {
  const { id } = await params
  const track = await getTrack(id)
  if (!track) notFound()
  const caseNumber = `BF-${track._id.slice(-8).toUpperCase()}`

  return (
    <Box sx={{ width: '100%', minWidth: 0, display: 'grid', gap: { xs: 4, md: 6 } }}>
      <LocaleMetadata
        title={`${track.name} — ${track.artist ?? ''}`.trim()}
        openGraphDescription={track.artist ? { key: 'artistDescription', values: { name: track.name, artist: track.artist } } : track.name}
        image={track.picture ?? undefined}
      />
      <article className="music-finding-paper">
        <FindingHeading caseNumber={caseNumber} />
        <Box sx={{
          display: 'grid', alignItems: 'center', minWidth: 0,
          gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(0, 290px) minmax(0, 1fr)' },
          gap: { xs: 3, md: 5 },
        }}>
          <div className="music-finding-artwork">
            <Box
              sx={{
                width: '100%',
                maxWidth: '100%',
                aspectRatio: '1',
                height: 'auto',
                flexShrink: 0,
                borderRadius: 'var(--wae-radius-artwork)', boxShadow: 'var(--wae-shadow-artwork)',
                overflow: 'hidden',
                bgcolor: 'background.default',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '2rem',
              }}
            >
              <PlayerArtwork picture={track.picture} name={track.name} />
            </Box>
          </div>
          <Box sx={{ minWidth: 0 }}>
            <Stack spacing={0.5} sx={{ minWidth: 0 }}>
              <Typography variant="h2" component="h1"
                sx={{ color: 'text.primary', fontFamily: 'Georgia, serif', fontWeight: 700, fontSize: { xs: 32, sm: 44, md: 54 }, overflowWrap: 'anywhere' }}>
                {track.name}
              </Typography>
              <Typography color="inherit" sx={{ overflowWrap: 'anywhere' }}>
                {track.artist}
              </Typography>
              {!!track.genres?.length && <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                <LocalizedText messageKey="metadataGenres" /> · {track.genres.join(' · ')}
              </Typography>}
              {track.externalIds?.discogsReleaseId && (
                <Typography component="a" variant="caption" color="inherit"
                  href={`https://www.discogs.com/release/${track.externalIds.discogsReleaseId}`}>
                  <LocalizedText messageKey="discogsCredit" />
                </Typography>
              )}
              {track.externalIds?.audioDbTrackId && (
                <Typography component="a" variant="caption" color="inherit"
                  href={`https://www.theaudiodb.com/track/${track.externalIds.audioDbTrackId}`}>
                  {'TheAudioDB'}
                </Typography>
              )}
              {track.provenance?.genreEvidence?.some(({ source }) => source === 'lastfm') && (
                <Typography component="a" href="https://www.last.fm/" variant="caption" color="inherit" sx={{ alignSelf: 'flex-start' }}>
                  {'Last.fm'}
                </Typography>
              )}
              <Typography variant="body2" color="inherit">
                <ListenCount trackId={track._id} value={track.listens} />
              </Typography>
            </Stack>
            <FindingProvenance track={track} />
            <Stack direction="row" spacing={1} sx={{
              alignItems: 'center', flexWrap: 'wrap', rowGap: 1, pt: 2.5,
              '& .MuiIconButton-root:not(.Mui-disabled)': { color: 'inherit' },
              '& .MuiIconButton-colorPrimary:not(.Mui-disabled)': { color: 'var(--archive-rust)' },
              '& :focus-visible': { outline: '2px solid var(--archive-rust)', outlineOffset: '2px' },
            }}>
              <PlayTrackButton track={track} />
              <FavoriteButton trackId={track._id} name={track.name} />
              <QueueTrackActions track={track} />
              <DownloadTrackButton track={track} />
            </Stack>
          </Box>
        </Box>
      </article>
      <ParasiteDock place="track" />
      <MusicFinding track={track} caseNumber={caseNumber} />
      <TrackModeration trackId={track._id} trackName={track.name} />

      <Box sx={{
        display: 'grid',
        gridTemplateRows: 'auto auto',
        gap: 2,
        minWidth: 0,
        minHeight: { md: 0 },
      }}>
        <Box component="section" aria-labelledby="lyrics-heading" sx={{
          py: 3, borderTop: '1px solid', borderColor: 'divider', maxWidth: '70ch',
          minHeight: 0, display: 'flex', flexDirection: 'column',
        }}>
          <Typography id="lyrics-heading" component="h2" sx={{ ...typeRoles.section, mb: 3 }}>
            <LocalizedText messageKey="lyrics" /></Typography>
          <Box tabIndex={0} role="region" aria-labelledby="lyrics-heading" sx={{ overflowY: 'visible', minHeight: 0 }}>
            <Typography color="text.primary" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {track.lyrics || <LocalizedText messageKey="lyricsUnavailable" />}
            </Typography>
          </Box>
        </Box>
        <Box role="region" aria-labelledby="comments-heading" sx={{ borderTop: '1px solid', borderColor: 'divider', py: 3, minWidth: 0, maxWidth: '70ch', overflowWrap: 'anywhere' }}>
          <CommentsSection key={track._id} trackId={track._id} />
        </Box>
      </Box>
    </Box>
  )
}
