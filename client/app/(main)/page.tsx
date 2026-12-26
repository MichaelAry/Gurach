import { Suspense } from 'react'
import { io } from 'next/cache'
import HomePage from '@/features/home/HomePage'
import { Releases, ReleasesFallback } from '@/features/home/Releases'
import { LocaleMetadata } from '@/i18n/LocaleMetadata'
import { getPublicHome } from '@/lib/server/home-public'

async function InitialReleases() {
  // The static shell can be built without Nest; the first page streams at runtime.
  await io()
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
