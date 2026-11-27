'use client'

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { useViewer } from '@/features/auth/ViewerProvider'

export const notificationsChanged = 'gurach:notifications-changed'
const NotificationCountContext = createContext<number | null>(null)

export function useNotificationCount() {
  return useContext(NotificationCountContext)
}

export function NotificationCountProvider({ children }: { children: ReactNode }) {
  const { user, confirmed, isConfirmed } = useViewer()
  const identity = confirmed ? user?.id : undefined
  const [result, setResult] = useState<{ identity: string; count: number | null } | null>(null)

  useEffect(() => {
    if (!identity) return
    let timer: number | undefined
    let request: AbortController | undefined

    function stop() {
      window.clearTimeout(timer)
      request?.abort()
    }

    const canPoll = () => document.visibilityState === 'visible' && isConfirmed(identity)

    function schedule(delay: number) {
      stop()
      if (canPoll()) timer = window.setTimeout(() => void poll(), delay)
    }

    const poll = async () => {
      if (!canPoll()) return
      const controller = new AbortController()
      request = controller
      try {
        const response = await fetch('/api/notifications/unread-count', {
          cache: 'no-store',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
        })
        if (!response.ok) throw new Error()
        const data: { count: number } = await response.json()
        if (!Number.isSafeInteger(data.count) || data.count < 0) throw new Error()
        if (!controller.signal.aborted && canPoll()) setResult({ identity, count: data.count })
      } catch {
        if (!controller.signal.aborted && canPoll()) setResult({ identity, count: null })
      } finally {
        if (!controller.signal.aborted && canPoll()) {
          request = undefined
          schedule(60_000)
        }
      }
    }

    const refresh = () => schedule(0)
    refresh()
    window.addEventListener(notificationsChanged, refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      stop()
      window.removeEventListener(notificationsChanged, refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [identity, isConfirmed])

  const count = result?.identity === identity ? result?.count ?? null : null
  return <NotificationCountContext.Provider value={count}>{children}</NotificationCountContext.Provider>
}
