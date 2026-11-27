// theme/index.ts
import { createTheme } from '@mui/material/styles'
import { darkColors, lightColors, radii, themeShadows } from './tokens'
import type { ThemeMode } from './preference'

export function createAppTheme(mode: ThemeMode) {
  const dark = mode === 'dark'
  const colors = dark ? darkColors : lightColors
  const shadows = themeShadows[mode]
  const focus = dark ? colors.focus : colors.textSecondary
  const mono = {
    25: colors.surface, 50: colors.page, 100: colors.surfaceMuted,
    200: colors.divider, 300: colors.border, 400: colors.controlBorder,
    500: colors.textSecondary, 600: colors.textSecondaryStrong, 700: colors.neutralStrong,
    800: colors.action, 900: colors.text,
  }

  return createTheme({
    palette: {
      mode,
      common: { white: lightColors.surface, black: lightColors.text },
      grey: { 50: mono[25], 100: mono[50], 200: mono[100], 300: mono[200], 400: mono[300], 500: mono[400], 600: mono[500], 700: mono[600], 800: mono[800], 900: mono[900], A100: mono[100], A200: mono[200], A400: mono[500], A700: mono[700] },

      primary: {
        main: colors.action,
        light: mono[500],
        dark: colors.actionHover,
        contrastText: colors.onAction,
      },
      secondary: {
        main: mono[500], // средний серый — для второстепенных элементов
        light: mono[300],
        dark: mono[700],
        contrastText: colors.onAction,
      },

      background: {
        default: colors.page,
        paper: colors.surface,
      },

      text: {
        primary: colors.text,
        secondary: mono[500],
        disabled: colors.textDisabled,
      },

      divider: mono[200],

      action: {
        active: mono[600],
        hover: colors.surfaceHover,
        selected: colors.surfaceSelected,
        disabled: colors.textDisabled,
        disabledBackground: mono[100],
        focus: colors.surfaceSelected,
      },

      // Muted semantic colors preserve recognizable feedback states.
      success: { main: dark ? '#AABB9D' : '#52634F', contrastText: colors.onAction },
      warning: { main: dark ? '#E0BE86' : '#75613D', contrastText: colors.onAction },
      error: { main: dark ? '#E4A49B' : '#8A514E', contrastText: colors.onAction },
      info: { main: dark ? '#A8C2CB' : '#52636B', contrastText: colors.onAction },
    },

    shape: {
      borderRadius: radii.control,
    },

    typography: {
      fontFamily: 'var(--font-onest), Arial, sans-serif',
      fontWeightLight: 400,
      fontWeightRegular: 400,
      fontWeightMedium: 500,
      fontWeightBold: 700,
      // Keep the existing MUI size and line-height scale. Onest does not need
      // Roboto's tracking adjustments, especially at small Cyrillic sizes.
      allVariants: { letterSpacing: '0em' },
      h1: { fontWeight: 700 },
      h2: { fontWeight: 700 },
      h3: { fontWeight: 600 },
      h4: { fontWeight: 600 },
      h5: { fontWeight: 600 },
      h6: { fontWeight: 600 },
      subtitle1: { fontWeight: 600 },
      subtitle2: { fontWeight: 600 },
      body1: { lineHeight: 1.6 },
      body2: { lineHeight: 1.55 },
      button: { fontWeight: 600, lineHeight: 1.5 },
    },

    components: {
      MuiLinearProgress: { styleOverrides: { root: { backgroundColor: colors.surfaceMuted }, bar: { backgroundColor: colors.accent } } },
      MuiAvatar: { styleOverrides: { root: { backgroundColor: colors.surfaceSelected, color: colors.text } } },
      MuiIconButton: { styleOverrides: { root: { minWidth: 44, minHeight: 44 } } },
      MuiDialog: { styleOverrides: { paper: { borderRadius: radii.panel, margin: 16, maxWidth: 'calc(100% - 32px)', maxHeight: 'calc(100dvh - 32px)', boxShadow: shadows.floating } } },
      MuiDialogTitle: { styleOverrides: { root: { fontSize: 28, fontWeight: 500, letterSpacing: '-.02em', lineHeight: 1.2, padding: 24, '@media(max-width:599px)': { fontSize: 24, padding: 20 } } } },
      MuiDialogActions: { styleOverrides: { root: { padding: '16px 24px', flexWrap: 'wrap', gap: 8 } } },
      MuiMenu: { styleOverrides: { paper: { borderRadius: radii.control, boxShadow: shadows.floating } } },
      MuiPopover: { styleOverrides: { paper: { boxShadow: shadows.floating } } },
      MuiAlert: { styleOverrides: { root: { borderRadius: radii.control, overflowWrap: 'anywhere' }, message: { minWidth: 0 }, action: { flexWrap: 'wrap' } } },
      MuiTab: { styleOverrides: { root: { textTransform: 'none' } } },
      MuiBackdrop: { styleOverrides: { root: { backgroundColor: dark ? '#120f0bc2' : 'rgba(41, 42, 40, 0.32)' } } },
      MuiOutlinedInput: { styleOverrides: { root: { backgroundColor: mono[25], '& .MuiOutlinedInput-notchedOutline': { borderColor: colors.controlBorder }, '&:hover .MuiOutlinedInput-notchedOutline': { borderColor: mono[400] } } } },
      MuiTableCell: { styleOverrides: { head: { backgroundColor: colors.surfaceMuted, fontWeight: 600 } } },
      MuiSnackbarContent: { styleOverrides: { root: { backgroundColor: colors.action, color: colors.onAction, boxShadow: 'none' } } },
      MuiSlider: { styleOverrides: { thumb: { '&:hover, &.Mui-focusVisible, &.Mui-active': { boxShadow: 'none', outline: `2px solid ${focus}`, outlineOffset: 3 } } } },
      MuiCssBaseline: {
        styleOverrides: (theme) => ({
          html: { fontFamily: theme.typography.fontFamily, scrollbarColor: `${mono[400]} ${mono[50]}` },
          ':root': { ...Object.fromEntries(Object.entries(mono).map(([key, value]) => [`--mono-${key}`, value])), ...Object.fromEntries(Object.entries(colors).map(([key, value]) => [`--wae-${key}`, value])), ...Object.fromEntries(Object.entries(radii).map(([key, value]) => [`--wae-radius-${key}`, `${value}px`])), ...Object.fromEntries(Object.entries(shadows).map(([key, value]) => [`--wae-shadow-${key}`, value])) },
          ':focus-visible': { outline: `2px solid ${focus}`, outlineOffset: 3 },
          '::selection': { background: colors.surfaceSelected, color: colors.text },
          a: { color: colors.action },
          'button, input, select, textarea': { fontFamily: 'inherit' },
        }),
      },
      MuiButtonBase: {
        styleOverrides: {
          root: ({ theme }) => ({
            fontWeight: theme.typography.fontWeightMedium,
            ...(dark && { '&.Mui-focusVisible': { outline: `2px solid ${focus}`, outlineOffset: 3 } }),
            '&[aria-pressed="true"]:not(.Mui-disabled)': {
              backgroundColor: colors.pressed,
              color: colors.text,
              '&:hover': { backgroundColor: colors.pressedHover },
              '@media (forced-colors: active)': {
                forcedColorAdjust: 'none',
                backgroundColor: 'Highlight',
                color: 'HighlightText',
              },
            },
          }),
        },
      },
      MuiFormLabel: {
        styleOverrides: {
          root: ({ theme }) => ({ fontWeight: theme.typography.fontWeightMedium }),
        },
      },
      // Плоские кнопки без «прыжка» регистра
      MuiButton: {
        defaultProps: { disableElevation: true },
        styleOverrides: {
          root: { minHeight: 44, borderRadius: radii.control, textTransform: 'none', padding: '8px 16px', transition: 'background-color 160ms ease, border-color 160ms ease', '&:active': { filter: 'brightness(0.96)' } },
          outlined: { borderColor: colors.controlBorder, color: colors.text, backgroundColor: colors.surfaceMuted, '&:hover': { backgroundColor: colors.surfaceHover, borderColor: colors.controlBorder } },
        },
      },
      // A soft edge distinguishes adjacent surfaces.
      MuiPaper: {
        styleOverrides: {
          root: { backgroundImage: 'none', boxShadow: 'none', border: `1px solid ${mono[200]}` },
          outlined: ({ theme }) => ({ borderColor: theme.palette.divider }),
        },
      },
      // AppBar в стиле «бумага», без elevation
      MuiAppBar: {
        defaultProps: { elevation: 0, color: 'transparent' },
        styleOverrides: {
          root: ({ theme }) => ({
            backgroundColor: theme.palette.background.paper,
            borderBottom: `1px solid ${theme.palette.divider}`,
          }),
        },
      },
      MuiTooltip: {
        styleOverrides: {
          tooltip: ({ theme }) => ({
            backgroundColor: theme.palette.text.primary,
            color: theme.palette.background.paper,
            fontSize: 12,
          }),
        },
      },
    },
  })
}
