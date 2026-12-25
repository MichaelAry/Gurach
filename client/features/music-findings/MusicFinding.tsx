'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useViewer } from '@/features/auth/ViewerProvider'
import { useLocale, useTranslations } from '@/i18n/LocaleProvider'
import { formatDate } from '@/i18n/messages'
import type { components } from '@/lib/api/schema'
import type { TrackDetail } from '@/features/tracks/types'
import { makeReceipt } from './receipt'
import './music-finding.css'

type Finding = components['schemas']['MusicFinding']
const stamps = ['rediscovered', 'unknownFeeling', 'safekeeping', 'unexplainedReplay', 'missingSummer', 'handleWithCare'] as const satisfies readonly Finding['stamps'][number][]
const EMPTY: Finding = { note: '', stamps: [] }
const LIMIT = 600

function accessLost(status: number) {
  return status === 401 || status === 403 || status === 404
}

type ArchiveTrack = Pick<TrackDetail, '_id' | 'name' | 'artist' | 'picture' | 'ownerId' | 'publishedAt' | 'album'>

export function FindingHeading({ caseNumber }: { caseNumber: string }) {
  const t = useTranslations('musicFinding')
  return <header className="music-finding-heading">
    <p>{t('bureau')}</p>
    <small>{t('caseNumber', { number: caseNumber })}</small>
  </header>
}

export function FindingProvenance({ track }: { track: ArchiveTrack }) {
  const t = useTranslations('musicFinding')
  const { locale } = useLocale()
  return <dl className="music-finding-provenance">
    <div><dt>{t('uploader')}</dt><dd>{track.ownerId ?? t('unknown')}</dd></div>
    <div><dt>{t('publication')}</dt><dd>{track.publishedAt ? formatDate(locale, track.publishedAt, true) : t('unknown')}</dd></div>
    <div><dt>{t('album')}</dt><dd>{track.album || t('unknown')}</dd></div>
  </dl>
}

export function MusicFinding({ track, caseNumber }: { track: ArchiveTrack; caseNumber: string }) {
  const { user, loading, confirmed, error, refresh } = useViewer()
  const t = useTranslations('musicFinding')
  return <section className="music-finding-testimony" aria-labelledby="testimony-heading">
    <h2 id="testimony-heading">{t('testimony')}</h2>
    {loading ? <p role="status">{t('loading')}</p> : user
      ? <FindingForm key={`${user.id}:${track._id}`} userId={user.id} track={track} caseNumber={caseNumber} />
      : error ? <p role="alert">{t('loadError')} <button onClick={refresh}>{t('retry')}</button></p>
      : confirmed ? <p>{t('guest')}{' '}<Link href={`/login?returnTo=${encodeURIComponent(`/tracks/${track._id}`)}`}>{t('signIn')}</Link></p>
      : <p role="status">{t('loading')}</p>}
  </section>
}

function FindingForm({ userId, track, caseNumber }: { userId: string; track: ArchiveTrack; caseNumber: string }) {
  const t = useTranslations('musicFinding')
  const { locale } = useLocale()
  const { confirmed, error: sessionError, refresh, isConfirmed } = useViewer()
  const endpoint = `/api/account/music-findings/${userId}/${track._id}`
  const [saved, setSaved] = useState<Finding | null>(null)
  const [draft, setDraft] = useState<Finding>(EMPTY)
  const [attempt, retry] = useState(0)
  const [state, setState] = useState<'loading' | 'idle' | 'unavailable' | 'loadError' | 'saveError' | 'exportError' | 'saved' | 'saving' | 'exporting'>('loading')
  const lifetime = useRef<AbortController | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    return () => controller.abort()
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const response = await fetch(endpoint, { cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]) })
        if (accessLost(response.status)) {
          if (!controller.signal.aborted) setState('unavailable')
          return
        }
        if (!response.ok) throw new Error('Load failed')
        const value: Finding = await response.json()
        if (controller.signal.aborted) return
        setSaved(value)
        setDraft(value)
        setState('idle')
      } catch {
        if (!controller.signal.aborted) setState('loadError')
      }
    }
    void load()
    return () => controller.abort()
  }, [endpoint, attempt])

  function closeCase() {
    setSaved(null)
    setDraft(EMPTY)
    setState('unavailable')
  }

  async function save() {
    if (!isConfirmed(userId) || !lifetime.current) return
    const { signal } = lifetime.current
    setState('saving')
    try {
      const response = await fetch(endpoint, {
        method: 'PUT', headers: { 'content-type': 'application/json', 'x-gurach-request': '1' }, body: JSON.stringify(draft),
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      })
      if (signal.aborted) return
      if (accessLost(response.status)) {
        closeCase()
        return
      }
      if (!response.ok) throw new Error('Save failed')
      const value: Finding = await response.json()
      if (signal.aborted) return
      setSaved(value)
      setDraft(value)
      setState('saved')
    } catch {
      if (!signal.aborted) setState('saveError')
    }
  }

  async function download() {
    if (!saved || !isConfirmed(userId) || !lifetime.current) return
    const { signal } = lifetime.current
    setState('exporting')
    try {
      const response = await fetch(endpoint, {
        cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      })
      if (signal.aborted) return
      if (accessLost(response.status)) {
        closeCase()
        return
      }
      if (!response.ok) throw new Error('Case unavailable')
      const value: Finding = await response.json()
      if (signal.aborted) return
      setSaved(value)
      setDraft(value)
      if (!value.note && !value.stamps.length) {
        setState('idle')
        return
      }
      const blob = await makeReceipt({
        heading: t('receipt'), caseNumber: t('caseNumber', { number: caseNumber }), title: track.name,
        details: [
          track.artist || t('unknownArtist'),
          `${t('uploader')} · ${track.ownerId ?? t('unknown')}`,
          `${t('publication')} · ${track.publishedAt ? formatDate(locale, track.publishedAt, true) : t('unknown')}`,
          `${t('album')} · ${track.album || t('unknown')}`,
        ],
        testimony: t('testimony'), note: value.note || t('emptyNote'), stamps: value.stamps.map(stamp => t(stamp)),
        cover: track.picture, signal,
      })
      if (signal.aborted) return
      if (isConfirmed(userId)) {
        const url = URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = url
        link.download = `gurach-${caseNumber}.png`
        link.click()
        window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
      }
      setState('idle')
    } catch {
      if (!signal.aborted) setState('exportError')
    }
  }

  if (sessionError) return <p role="alert">{t('sessionError')} <button onClick={refresh}>{t('retry')}</button></p>
  if (state === 'unavailable') return <p role="alert">{t('unavailable')}</p>
  if (state === 'loadError') return <p role="alert">{t('loadError')}{' '}
    <button onClick={() => { setState('loading'); retry(value => value + 1) }}>{t('retry')}</button></p>
  if (!saved) return <p role="status">{t('loading')}</p>

  const length = Array.from(draft.note).length
  const dirty = draft.note !== saved.note || draft.stamps.join(',') !== saved.stamps.join(',')
  const busy = !confirmed || state === 'saving' || state === 'exporting'
  const status = state === 'saved' || state === 'saving' || state === 'exporting' ? t(state) : ''
  return <form onSubmit={event => { event.preventDefault(); if (!busy && dirty && length <= LIMIT) void save() }}>
    <p>{t('private')}</p>
    <label htmlFor="finding-note">{t('note')}</label>
    <textarea id="finding-note" rows={4} value={draft.note} disabled={busy}
      aria-describedby="finding-limit" aria-invalid={length > LIMIT}
      onChange={event => { setDraft({ ...draft, note: event.target.value }); setState('idle') }} />
    <small id="finding-limit">{t('limit', { count: length, limit: LIMIT })}</small>
    <fieldset disabled={busy}>
      <legend>{t('stamps')}</legend>
      <div className="music-finding-stamps">{stamps.map(stamp =>
        <button type="button" key={stamp} aria-pressed={draft.stamps.includes(stamp)} onClick={() => {
          setDraft({ ...draft, stamps: draft.stamps.includes(stamp)
            ? draft.stamps.filter(value => value !== stamp)
            : [...draft.stamps, stamp] })
          setState('idle')
        }}>{t(stamp)}</button>
      )}</div>
    </fieldset>
    <div className="music-finding-buttons">
      <button type="submit" disabled={busy || !dirty || length > LIMIT}>{t(state === 'saveError' ? 'retrySave' : 'save')}</button>
      <button type="button" disabled={busy || dirty || (!saved.note && !saved.stamps.length)} onClick={() => void download()}>{t('export')}</button>
    </div>
    {dirty && <small>{t('unsaved')}</small>}
    <div role="status">{status}</div>
    {(state === 'saveError' || state === 'exportError') && <div role="alert">{t(state)}</div>}
  </form>
}
