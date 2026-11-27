'use client'

import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { ThemeProvider, useTheme } from '@mui/material/styles'
import { usePlayerTransport } from './PlayerProvider'
import { useArtworkPalette } from './useArtworkPalette'
import { fullscreenArtworkTheme } from './fullscreenArtworkTheme'

const ArtworkThemeContext = createContext<ReturnType<typeof fullscreenArtworkTheme> | null>(null)

export function useFullscreenArtworkTheme() {
  return useContext(ArtworkThemeContext)
}

export function FullscreenPlayerTheme({ children }: { children: ReactNode }) {
  const { current } = usePlayerTransport()
  const palette = useArtworkPalette(current?.picture)
  const theme = useTheme()
  const artworkTheme = useMemo(() => palette && fullscreenArtworkTheme(theme, palette), [theme, palette])
  return (
    <ArtworkThemeContext.Provider value={artworkTheme}>
      <ThemeProvider theme={artworkTheme?.theme ?? theme}>{children}</ThemeProvider>
    </ArtworkThemeContext.Provider>
  )
}
