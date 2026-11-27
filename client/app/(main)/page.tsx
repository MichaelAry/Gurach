import { Suspense } from 'react'
import HomePage from '@/features/home/HomePage'
import { Releases, ReleasesFallback } from '@/features/home/Releases'
import { LocaleMetadata } from '@/i18n/LocaleMetadata'
import { getPublicHome } from '@/lib/server/home-public'

async function InitialReleases() {
  const page = await getPublicHome('releases', null).catch(() => null)
  return <Releases initialPage={page} />
}

export default function Page() {
  return (
    <>
      <LocaleMetadata />
      <HomePage releases={
        <Suspense fallback={<ReleasesFallback />}>
          <InitialReleases />
        </Suspense>
      } />
    </>
  )
}
