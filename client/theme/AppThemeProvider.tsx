// theme/AppThemeProvider.tsx
'use client'

import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState } from 'react'
import { CssBaseline, ThemeProvider } from '@mui/material'
import { createAppTheme } from './index'
import { createTheme } from '@mui/material/styles'
import { enUS, ruRU } from '@mui/material/locale'
import { useLocale } from '@/i18n/LocaleProvider'
import { themeCookie, type ThemeMode } from './preference'

function localizedThemes(mode: ThemeMode) {
  const theme = createAppTheme(mode)
  return { en: createTheme(theme, enUS), ru: createTheme(theme, ruRU) }
}

const themes = { light: localizedThemes('light'), dark: localizedThemes('dark') }
const ThemePreferenceContext = createContext<{
  mode: ThemeMode
  setMode: (mode: ThemeMode) => void
} | null>(null)

export function useThemePreference() {
  const preference = useContext(ThemePreferenceContext)
  if (!preference) throw new Error('useThemePreference requires AppThemeProvider')
  return preference
}

// Keep MUI's theme functions on this side of the server/client boundary.
export function AppThemeProvider({ children, initialMode }: { children: React.ReactNode; initialMode: ThemeMode }) {
  const { locale } = useLocale()
  const [mode, updateMode] = useState(initialMode)
  const setMode = useCallback((next: ThemeMode) => {
    updateMode(next)
    try {
      document.cookie = `${themeCookie}=${next}; Path=/; Max-Age=31536000; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`
    } catch { /* Theme switching remains available when cookie writes are blocked. */ }
  }, [])
  useLayoutEffect(() => { document.documentElement.dataset.theme = mode }, [mode])
  const preference = useMemo(() => ({ mode, setMode }), [mode, setMode])

  return (
    <ThemePreferenceContext.Provider value={preference}>
      <ThemeProvider theme={themes[mode][locale]}>
        <CssBaseline enableColorScheme />
        {children}
      </ThemeProvider>
    </ThemePreferenceContext.Provider>
  )
}
