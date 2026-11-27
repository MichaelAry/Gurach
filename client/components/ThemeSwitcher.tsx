'use client'

import { IconButton, Tooltip } from '@mui/material'
import DarkModeOutlined from '@mui/icons-material/DarkModeOutlined'
import LightModeOutlined from '@mui/icons-material/LightModeOutlined'
import { useTranslations } from '@/i18n/LocaleProvider'
import { useThemePreference } from '@/theme/AppThemeProvider'

export function ThemeSwitcher() {
  const t = useTranslations('navigation')
  const { mode, setMode } = useThemePreference()
  const next = mode === 'light' ? 'dark' : 'light'
  const label = t(next === 'dark' ? 'switchToDarkTheme' : 'switchToLightTheme')

  return (
    <Tooltip title={label}>
      <IconButton aria-label={label} onClick={() => setMode(next)}>
        {next === 'dark' ? <DarkModeOutlined /> : <LightModeOutlined />}
      </IconButton>
    </Tooltip>
  )
}
