'use client'

import { createContext, useCallback, useContext, useState, type ReactNode } from 'react'
import { usePathname } from 'next/navigation'
import { QueuePanel } from './QueuePanel'

const OpenQueueContext = createContext<(() => void) | null>(null)

export function useOpenQueue() {
  const openQueue = useContext(OpenQueueContext)
  if (!openQueue) throw new Error('QueuePanelProvider is required')
  return openQueue
}

export function QueuePanelProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  const [panel, setPanel] = useState<{ pathname: string; open: boolean } | null>(null)

  if (panel && panel.pathname !== pathname) setPanel(null)
  const openQueue = useCallback(() => setPanel({ pathname, open: true }), [pathname])
  const closeQueue = useCallback(() => {
    setPanel((current) => current?.pathname === pathname ? { ...current, open: false } : current)
  }, [pathname])

  return (
    <OpenQueueContext.Provider value={openQueue}>
      {children}
      {panel?.pathname === pathname && <QueuePanel key={pathname} open={panel.open} onClose={closeQueue} />}
    </OpenQueueContext.Provider>
  )
}
