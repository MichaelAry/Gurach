'use client'
import { useText } from '@/i18n/LocaleProvider'
import { LocaleMetadata } from '@/i18n/LocaleMetadata'
import { useViewer } from '@/features/auth/ViewerProvider'
import Link from 'next/link'
import { PageHeader } from '@/components/ui/PageHeader'
import { Box, Button, Typography } from '@mui/material'
import { UploadTrackForm } from '@/features/tracks/components/UploadTrackForm'

function UploadContent() {
  const lt = useText()

  const { user, loading } = useViewer()
  return (
    <Box sx={{ maxWidth: 680, width: '100%', mx: 'auto' }}>
      <PageHeader title={lt('uploadTracks')} />
      {loading ? <Typography role="status">{lt('checkingSession')}</Typography>
        : !user ? <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}><Typography color="text.secondary">{lt('signInToUploadTracks')}</Typography><Button component={Link} href="/login?returnTo=/upload">{lt('signIn')}</Button></Box>
          : <UploadTrackForm />}
    </Box>
  )
}

export default function UploadPage() {
  return <><LocaleMetadata /><UploadContent /></>
}
