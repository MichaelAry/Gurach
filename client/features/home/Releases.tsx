'use client'

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Button, Typography } from '@mui/material'
import type { components } from '@/lib/api/schema'
import { useTranslations } from '@/i18n/LocaleProvider'
import { BlockState } from './BlockState'
import { MusicRows, Section } from './MusicSection'

type HomeReleasesPage = components['schemas']['HomeReleasesPage']
const subscribeHydration = () => () => {}
// Do not let a click on the server-rendered button happen before React hydrates it.
const useHydrated = () => useSyncExternalStore(subscribeHydration, () => true, () => false)

function initialState(initialPage: HomeReleasesPage | null) {
  return { initialPage, page: initialPage, loading: false, error: initialPage === null }
}

export function Releases({ initialPage }: { initialPage: HomeReleasesPage | null }) {
  const t = useTranslations('home')
  const [state, setState] = useState(() => initialState(initialPage))
  const hydrated = useHydrated()
  const requestRef = useRef<AbortController | null>(null)
  if (state.initialPage !== initialPage) setState(initialState(initialPage))

  useEffect(() => () => {
    requestRef.current?.abort()
    requestRef.current = null
  }, [initialPage])

  const { page, loading, error } = state
  async function loadPage() {
    if (requestRef.current) return
    const cursor = page?.nextCursor
    const controller = new AbortController()
    requestRef.current = controller
    setState({ ...state, loading: true, error: false })
    try {
      const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''
      const response = await fetch(`/api/home/releases${query}`, { signal: controller.signal, cache: 'no-store' })
      if (!response.ok) throw new Error('Could not load releases')
      const next: HomeReleasesPage = await response.json()
      if (controller.signal.aborted) return
      const items = page
        ? [...new Map([...page.items, ...next.items].map((track) => [track._id, track])).values()]
        : next.items
      setState({ ...state, loading: false, error: false, page: { items, nextCursor: next.nextCursor } })
    } catch {
      if (!controller.signal.aborted) setState({ ...state, loading: false, error: true })
    } finally {
      if (requestRef.current === controller) requestRef.current = null
    }
  }

  return (
    <Section title={t('releases')} href="/tracks">
      {page && <MusicRows tracks={page.items} />}
      {page?.items.length === 0 && <Typography color="text.secondary">{t('releasesEmpty')}</Typography>}
      <BlockState loading={loading} error={error} retry={loadPage} />
      {page?.nextCursor && !error && (
        <Button disabled={!hydrated || loading} onClick={loadPage}>{t('more')}</Button>
      )}
    </Section>
  )
}

export function ReleasesFallback() {
  const t = useTranslations('home')
  return (
    <Section title={t('releases')} href="/tracks">
      <BlockState loading />
    </Section>
  )
}
