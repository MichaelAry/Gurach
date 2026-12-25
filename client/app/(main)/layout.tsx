import { connection } from 'next/server'
import { FavoritesProvider } from '@/features/favorites/FavoritesProvider'
import { ListenCountsProvider } from '@/features/tracks/components/ListenCountsProvider'
import { PlayerProvider } from '@/components/player/PlayerProvider'
import { MainShell } from '@/components/MainShell'
import type { Viewport } from 'next'
import { ViewerProvider } from '@/features/auth/ViewerProvider'
import { ParasiteProvider } from '@/features/interface-parasite/ParasiteProvider'

export const viewport: Viewport = { viewportFit: 'cover' }

export const instant = false

export default async function MainLayout({
  children,
}: {
  children: React.ReactNode
}) {
  // The shell uses the request's locale; do not prerender it with context defaults.
  await connection()
  return (
    // Плеер живёт на всех страницах (main): контекст + <audio> + нижний бар
    <ViewerProvider><ParasiteProvider><FavoritesProvider><ListenCountsProvider>
      <PlayerProvider>
        {/* Keep page headings in the initial HTML. Stream slow sections within each page. */}
        <MainShell>{children}</MainShell>
      </PlayerProvider>
    </ListenCountsProvider></FavoritesProvider></ParasiteProvider></ViewerProvider>
  )
}
