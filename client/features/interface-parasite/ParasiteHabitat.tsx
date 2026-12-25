'use client'

import { useId, useRef, useState, type PointerEvent } from 'react'
import { Button } from '@mui/material'
import { useViewer } from '@/features/auth/ViewerProvider'
import { useLocale, useText } from '@/i18n/LocaleProvider'
import { useParasite } from './ParasiteProvider'
import { modeOf, nestLevel, type Corner, type Place } from './parasite'
import { useParasiteJourney } from './ParasiteJourney'
import './parasite.css'

type Journey = NonNullable<ReturnType<typeof useParasiteJourney>>
type Pose = Journey['pose']

const poseText = {
  idle: 'parasiteIdle',
  sleeping: 'parasiteSleeping',
  exploring: 'parasiteExploring',
  nesting: 'parasiteNesting',
  found: 'parasiteFound',
  greeting: 'parasiteGreeting',
  carrying: 'parasiteCarrying',
} as const

function Creature({ pose }: { pose: Pose }) {
  const curled = pose === 'sleeping'
  const raised = ['exploring', 'found', 'greeting', 'carrying'].includes(pose)
  return <svg className="parasite-creature" viewBox="0 0 88 60" aria-hidden="true" focusable="false">
    <ellipse cx="43" cy="53" rx="32" ry="3" fill="#33261e" opacity=".18" />
    <g className="parasite-gait" stroke="#38261d" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      {curled ? <>
        <path fill="#b96745" d="M13 43C13 28 24 21 38 21c14 0 22 9 22 18 0 7-6 12-16 12H26c-8 0-13-3-13-8Z" />
        <path fill="#ebae7d" d="M43 44c-3-9 7-16 19-14l-3 5c8 1 14 6 13 10s-8 6-17 6c-8 0-11-3-12-7Z" />
        <path fill="none" d="M60 43q3 3 5 0M19 42q1-13 14-14" />
      </> : <>
        <path fill="#b96745" d="M24 48C8 51 5 41 9 29c3 11 8 11 16 9Z" />
        <path fill="#b96745" d={raised ? 'M20 43C22 28 38 23 51 29l3 18-9 4H24Z' : 'M19 45C18 31 29 25 43 27l13 6-2 15-12 3H24Z'} />
        <path fill="none" d="m29 47-4 5m17-4-2 4M24 39q7-9 14-6" />
        <g transform={raised ? 'translate(4 -10) rotate(-9 57 34)' : undefined}>
          <path fill="#ebae7d" d="M43 38c1-6 3-10 6-11l-3-10c7 0 12 3 15 8l8-3-3 8 9 6c3 2 0 6-5 7l-19 1c-6 0-9-2-8-6Z" />
          <circle cx="62" cy="34" r="2" fill="#38261d" stroke="none" />
        </g>
        {pose === 'nesting' && <path fill="none" stroke="#46634e" strokeWidth="3" d="M52 49q7-5 19-1l8-5m-13 4 3-5" />}
        {pose === 'found' && <path fill="#91bba3" d="m58 46 9-6 10 4-4 8-13-1Z" />}
        {pose === 'carrying' && <path fill="#e7c687" d="m57 45 18-5 6 9-9 6-14-4Z" />}
        {pose === 'greeting' && <path fill="none" d="m51 48 5-7 4 2" />}
        {pose === 'exploring' && <path fill="none" stroke="#46634e" d="m77 12 3-3m0 8 5-1" />}
      </>}
    </g>
  </svg>
}

export function ParasiteNest({ trackId }: { trackId?: string }) {
  const { habitat } = useParasite()
  const { confirmed } = useViewer()
  const level = nestLevel(habitat?.memory, trackId)
  const corner = habitat?.memory.tracks.find(row => row.id === trackId)?.corner
  if (!confirmed || !level) return null
  return <svg className="parasite-nest" data-nest-level={level} data-corner={corner} viewBox="0 0 100 100" aria-hidden="true" focusable="false">
    <path className="parasite-nest-shadow" d="M2 82q3 11 17 15h29M98 19Q93 4 77 3h-8" />
    <path d="M2 82q3 11 17 15h29M98 19Q93 4 77 3h-8" />
    {level >= 2 && <path d="M2 71q3 19 19 23l14 4M98 31Q96 13 81 6L64 2m-60 88 10-4m69-78 3-6" />}
    {corner && <path className="parasite-nest-thread" d={corner === 'left' ? 'M3 94q17-6 29 5m-24-9 3 7' : 'M98 17Q94 8 72 2m17 7 5-6'} />}
    {level >= 3 && <path className="parasite-nest-thread" d="M3 97Q15 84 29 95q8 4 27 2M98 23Q84 20 89 9q4-7-12-7M9 90l3-17m80-61 5-9m-68 91 2-8" />}
  </svg>
}

export function ParasiteShelf() {
  return <ParasiteDock place="home" />
}

export function ParasiteDock({ place }: { place: Place }) {
  const { habitat, setMode } = useParasite()
  const { confirmed, user } = useViewer()
  const lt = useText()
  const journey = useParasiteJourney()
  const invite = useRef<HTMLButtonElement>(null)
  const perch = useRef<HTMLButtonElement>(null)
  if (!habitat || !confirmed || (place === 'favorites' && !user)) return null
  const mode = modeOf(habitat.memory)
  const home = place === 'home'
  if (!home && (mode !== 'walk' || journey?.place !== place)) return null
  return <aside className="parasite-shelf" data-place={place} aria-label={lt('parasiteName')}>
    {journey?.visible && journey.place === place
      ? <Shelter journey={journey} home={home} perch={perch} focusInvite={() => requestAnimationFrame(() => invite.current?.focus({ preventScroll: true }))} />
      : !home && <Button ref={invite} className="parasite-toggle" size="small" onClick={() => {
        journey?.invite()
        requestAnimationFrame(() => perch.current?.focus({ preventScroll: true }))
      }}>{lt('parasiteInvite')}</Button>}
    {home && <div className="parasite-controls">
      {mode !== 'hidden' && <>
        <Button className="parasite-toggle" size="small" aria-pressed={mode === 'home'}
          onClick={() => setMode('home')}>{lt('parasiteShelfMode')}</Button>
        <Button className="parasite-toggle" size="small" aria-pressed={mode === 'walk'}
          onClick={() => setMode('walk')}>{lt('parasiteWalkMode')}</Button>
      </>}
      <Button className="parasite-toggle" size="small" onClick={() => setMode(mode === 'hidden' ? 'home' : 'hidden')}>
        {lt(mode === 'hidden' ? 'parasiteShow' : 'parasiteHide')}
      </Button>
    </div>}
  </aside>
}

function Shelter({ journey, home, focusInvite, perch }: {
  journey: Journey; home: boolean; focusInvite: () => void; perch: React.RefObject<HTMLButtonElement | null>
}) {
  const lt = useText()
  const { locale } = useLocale()
  const id = useId()
  const { item, open, result, pose } = journey
  const busy = result?.status === 'loading'
  const feedback = result?.status === 'missing' ? 'parasiteMissing'
    : busy ? 'parasiteSearching'
      : result?.status === 'error' ? 'parasiteFindError'
        : result?.status === 'empty' ? 'parasiteNoFind' : null
  const displayDate = item?.date ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(item.date) : null
  const refocus = () => perch.current?.focus({ preventScroll: true })
  function finish(action: () => void) { action(); refocus() }

  return <div className="parasite-encounter" onKeyDown={event => {
    if (event.key === 'Escape' && open) { event.stopPropagation(); finish(journey.close) }
  }}>
    <button ref={perch} className="parasite-perch" type="button" data-pose={pose} aria-label={lt('parasiteGreet')}
      aria-expanded={open} aria-controls={open ? id : undefined} onClick={journey.greet}>
      <Creature key={pose} pose={pose} />
    </button>
    <div className="parasite-note">
      <span>{lt(poseText[pose])}</span>
      {home && journey.memory.stored && !open && <Button className="parasite-toggle" size="small" onClick={journey.greet}>
        {lt('parasiteStored')}
      </Button>}
    </div>
    {!home && <Button className="parasite-toggle" size="small" onClick={() => { journey.sendHome(); focusInvite() }}>{lt('parasiteGoHome')}</Button>}

    {open && <div className="parasite-pocket" id={id}>
      <span role="status" className={feedback ? undefined : 'parasite-announcement'}>
        {feedback ? lt(feedback) : item ? lt(poseText[pose]) : ''}
      </span>
      {item && <div className="parasite-item" data-kind={item.kind}>
        <span className="parasite-paper" aria-hidden="true" />
        <div>
          <Button className="parasite-toggle" size="small" disabled={busy}
            onClick={() => journey.openTrack(item.track._id)}>
            {item.track.name}{item.track.artist && ` · ${item.track.artist}`}
          </Button>
          {displayDate && <div className="parasite-date">{lt('parasiteLastSeen', { date: displayDate })}</div>}
        </div>
      </div>}
      <div className="parasite-actions">
        {!item && <><Button size="small" disabled={busy} onClick={() => journey.search('oldest')}>{lt('parasiteOldest')}</Button>
          <Button size="small" disabled={busy} onClick={() => journey.search('familiar')}>{lt('parasiteFamiliar')}</Button></>}
        {result?.status === 'error' && <Button size="small" onClick={journey.retry}>{lt('tryAgain')}</Button>}
        {item?.kind === 'found' && <>
          <Button size="small" disabled={busy} onClick={() => {
            if (home) finish(journey.storeFound)
            else { journey.storeFound(); focusInvite() }
          }}>{lt(journey.memory.stored && journey.memory.stored !== item.track._id ? 'parasiteReplaceStored' : 'parasiteStore')}</Button>
          {item.track.artist && <Button size="small" disabled={busy} onClick={() => finish(() => journey.sign('artist'))}>{lt('parasiteMoreLikeThis')}</Button>}
          <Button size="small" disabled={busy} onClick={() => finish(() => journey.sign('skip'))}>{lt('parasiteSkip')}</Button>
        </>}
        {item?.kind === 'label' && <Button size="small" disabled={busy} onClick={() => finish(journey.fold)}>{lt('parasiteFold')}</Button>}
        {item && <Button size="small" disabled={busy} onClick={() => finish(journey.returnItem)}>{lt('parasiteReturnItem')}</Button>}
        {journey.latestLabel && item?.kind !== 'label' && <Button size="small" disabled={busy} onClick={() => journey.showLabel(journey.latestLabel!)}>
          {lt('parasiteSeeLabel')}
        </Button>}
        {home && journey.memory.stored && <Button size="small" disabled={busy} onClick={() => journey.openTrack(journey.memory.stored!, true)}>
          {lt('parasiteOpenStored')}
        </Button>}
      </div>
      {home && journey.thread && <Thread key={journey.thread.id} weave={corner => finish(() => journey.weave(corner))} />}
      {home && journey.memory.labels.length > 0 && <ul className="parasite-labels">
        {journey.memory.labels.map((label, index) => <li key={label}>
          <Button size="small" disabled={busy} onClick={() => journey.showLabel(label)}>{lt('parasitePaperLabel', { p0: index + 1 })}</Button>
          <Button size="small" onClick={() => finish(() => journey.removeLabel(label))}
            aria-label={lt('parasiteRemoveLabel', { p0: index + 1 })}>{lt('remove')}</Button>
        </li>)}
      </ul>}
      <div className="parasite-actions">
        {home && <Button size="small" onClick={() => finish(journey.clear)}>{lt('parasiteClear')}</Button>}
        <Button size="small" onClick={() => finish(journey.close)}>{lt('close')}</Button>
      </div>
    </div>}
  </div>
}

function Thread({ weave }: { weave: (corner: Corner) => void }) {
  const lt = useText()
  const targets = useRef<HTMLDivElement>(null)
  const [dragging, setDragging] = useState(false)
  function drop(event: PointerEvent<HTMLSpanElement>) {
    if (!dragging) return
    setDragging(false)
    const button = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-thread-corner]')
    const corner = button?.dataset.threadCorner
    if (targets.current?.contains(button ?? null) && (corner === 'left' || corner === 'right')) weave(corner)
  }

  return <div className="parasite-thread">
    <span className="parasite-fiber" data-dragging={dragging} aria-hidden="true" onPointerDown={event => {
      if (event.button !== 0) return
      event.currentTarget.setPointerCapture(event.pointerId)
      setDragging(true)
    }} onPointerUp={drop} onPointerCancel={() => setDragging(false)} onLostPointerCapture={() => setDragging(false)} />
    <span>{lt('parasiteThread')}</span>
    <div ref={targets} className="parasite-actions">
      <Button size="small" data-thread-corner="left" onClick={() => weave('left')}>{lt('parasiteLeft')}</Button>
      <Button size="small" data-thread-corner="right" onClick={() => weave('right')}>{lt('parasiteRight')}</Button>
    </div>
  </div>
}
