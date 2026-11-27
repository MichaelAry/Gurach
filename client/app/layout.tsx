// app/layout.tsx
import { AppRouterCacheProvider } from '@mui/material-nextjs/v16-appRouter'
import { getLocale } from '@/i18n/server'
import { FormValidation } from '@/i18n/FormValidation'
import { LocaleProvider } from '@/i18n/LocaleProvider'
import localFont from 'next/font/local'
import { cookies } from 'next/headers'

import { AppThemeProvider } from '@/theme/AppThemeProvider'
import { themeCookie } from '@/theme/preference'
import './globals.css'

// Apply the saved locale and theme on the initial render.
// Allow this root layout to wait for the request with Cache Components enabled.
export const instant = false

const onest = localFont({
  src: './fonts/Onest-Variable.woff2',
  variable: '--font-onest',
  weight: '100 900',
  style: 'normal',
  display: 'swap',
  preload: true,
  adjustFontFallback: 'Arial',
})

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const [locale, cookieStore] = await Promise.all([getLocale(), cookies()])
  const mode = cookieStore.get(themeCookie)?.value === 'dark' ? 'dark' : 'light'
  return (
    <html data-scroll-behavior="smooth" data-theme={mode} lang={locale} className={onest.variable}>
      <body suppressHydrationWarning>
        <AppRouterCacheProvider>
          <LocaleProvider initialLocale={locale}>
            <AppThemeProvider initialMode={mode}><FormValidation />{children}</AppThemeProvider>
          </LocaleProvider>
        </AppRouterCacheProvider>
      </body>
    </html>
  )
}
