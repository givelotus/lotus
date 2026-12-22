import lotusTokens from '../../tokens.json'

export type SignetStoneId =
  | 'carnelian'
  | 'lapis'
  | 'bloodstone'
  | 'onyx'
  | 'sardonyx'
  | 'classic'

export type SignetThemeId = SignetStoneId | 'brand'

export type UiBrandThemeId = 'lotus' | 'rapture' | SignetThemeId

export const SIGNET_STONE_IDS: readonly SignetStoneId[] = Object.freeze([
  'carnelian',
  'lapis',
  'bloodstone',
  'onyx',
  'sardonyx',
  'classic',
])

export const SIGNET_THEME_IDS: readonly SignetThemeId[] = Object.freeze([
  ...SIGNET_STONE_IDS,
  'brand',
])

export const UI_BRAND_THEME_IDS: readonly UiBrandThemeId[] = Object.freeze([
  'lotus',
  'rapture',
  ...SIGNET_THEME_IDS,
])

export interface UiThemeModeColors {
  readonly bg: string
  readonly paper: string
  readonly active: string
  readonly ink: string
  readonly onAccent: string
  readonly primaryText: string
  readonly secondaryText: string
  readonly accentText: string
  readonly headerBg: string
  readonly headerInk: string
}

export interface UiBrandPalette {
  readonly id: Exclude<UiBrandThemeId, 'brand'>
  readonly label: string
  readonly primary: string
  readonly secondary: string
  readonly accent: string
  /** Optional dark-mode `--ui-accent` override (palettes whose dark accent differs from `accent`). */
  readonly darkAccent?: string
  readonly light: UiThemeModeColors
  readonly dark: UiThemeModeColors
}

const lotusLight = lotusTokens.themes.light
const lotusDark = lotusTokens.themes.dark

export const UI_BRAND_PALETTES: Readonly<
  Record<Exclude<UiBrandThemeId, 'brand'>, UiBrandPalette>
> = Object.freeze({
  lotus: {
    id: 'lotus',
    label: lotusTokens.brand,
    primary: lotusLight.accent.primary,
    secondary: lotusLight.accent.hover,
    accent: lotusLight.accent.primary,
    darkAccent: lotusDark.accent.primary,
    light: {
      bg: lotusLight.surface.bg,
      paper: lotusLight.surface.paper,
      active: lotusLight.surface.muted,
      ink: lotusLight.ink.primary,
      onAccent: lotusLight.ink.onAccent,
      primaryText: lotusLight.accent.text,
      secondaryText: lotusLight.ink.secondary,
      accentText: lotusLight.accent.text,
      headerBg: lotusLight.surface.paper,
      headerInk: lotusLight.ink.primary,
    },
    dark: {
      bg: lotusDark.surface.bg,
      paper: lotusDark.surface.paper,
      active: lotusDark.surface.muted,
      ink: lotusDark.ink.primary,
      onAccent: lotusDark.ink.onAccent,
      primaryText: lotusDark.accent.text,
      secondaryText: lotusDark.ink.secondary,
      accentText: lotusDark.accent.text,
      headerBg: lotusDark.surface.paper,
      headerInk: lotusDark.ink.primary,
    },
  },
  rapture: {
    id: 'rapture',
    label: 'Rapture',
    primary: '#805612',
    secondary: '#505663',
    accent: '#D4A551',
    light: {
      bg: '#F6F0E5',
      paper: '#FFFBF3',
      active: '#EBDCC0',
      ink: '#201C15',
      onAccent: '#FFFFFF',
      primaryText: '#805612',
      secondaryText: '#505663',
      accentText: '#805612',
      headerBg: '#FFFBF3',
      headerInk: '#201C15',
    },
    dark: {
      bg: '#0B0F17',
      paper: '#151922',
      active: '#2B251C',
      ink: '#F6F0E5',
      onAccent: '#FFF7E9',
      primaryText: '#E8BC70',
      secondaryText: '#B6B4B6',
      accentText: '#E8BC70',
      headerBg: '#0B0F17',
      headerInk: '#F6F0E5',
    },
  },
  carnelian: {
    id: 'carnelian',
    label: 'Carnelian',
    primary: '#C8431E',
    secondary: '#9C2E14',
    accent: '#D97706',
    light: {
      bg: '#FAF6F3',
      paper: '#FFFFFF',
      active: '#F0E6E0',
      ink: '#1F1612',
      onAccent: '#FFFFFF',
      primaryText: '#A93515',
      secondaryText: '#9C2E14',
      accentText: '#92400E',
      headerBg: '#FFFFFF',
      headerInk: '#1F1612',
    },
    dark: {
      bg: '#130F0E',
      paper: '#1E1816',
      active: '#2A201C',
      ink: '#F4EDE8',
      onAccent: '#FFFFFF',
      primaryText: '#F07A5B',
      secondaryText: '#FDBA74',
      accentText: '#FBBF24',
      headerBg: '#130F0E',
      headerInk: '#F4EDE8',
    },
  },
  lapis: {
    id: 'lapis',
    label: 'Lapis Lazuli',
    primary: '#2563EB',
    secondary: '#1D4ED8',
    accent: '#EAB308',
    light: {
      bg: '#F4F7FB',
      paper: '#FFFFFF',
      active: '#E2E8F0',
      ink: '#0F172A',
      onAccent: '#FFFFFF',
      primaryText: '#1D4ED8',
      secondaryText: '#1E40AF',
      accentText: '#854D0E',
      headerBg: '#FFFFFF',
      headerInk: '#0F172A',
    },
    dark: {
      bg: '#0B1120',
      paper: '#151F32',
      active: '#1E293B',
      ink: '#E2E8F0',
      onAccent: '#FFFFFF',
      primaryText: '#60A5FA',
      secondaryText: '#93C5FD',
      accentText: '#FACC15',
      headerBg: '#0B1120',
      headerInk: '#E2E8F0',
    },
  },
  bloodstone: {
    id: 'bloodstone',
    label: 'Bloodstone',
    primary: '#15803D',
    secondary: '#166534',
    accent: '#B91C1C',
    light: {
      bg: '#F3F8F4',
      paper: '#FFFFFF',
      active: '#E2EEE5',
      ink: '#102014',
      onAccent: '#FFFFFF',
      primaryText: '#166534',
      secondaryText: '#14532D',
      accentText: '#991B1B',
      headerBg: '#FFFFFF',
      headerInk: '#102014',
    },
    dark: {
      bg: '#09140C',
      paper: '#132217',
      active: '#182C1E',
      ink: '#E2ECE4',
      onAccent: '#FFFFFF',
      primaryText: '#4ADE80',
      secondaryText: '#86EFAC',
      accentText: '#F87171',
      headerBg: '#09140C',
      headerInk: '#E2ECE4',
    },
  },
  onyx: {
    id: 'onyx',
    label: 'Onyx',
    primary: '#475569',
    secondary: '#334155',
    accent: '#94A3B8',
    light: {
      bg: '#F8FAFC',
      paper: '#FFFFFF',
      active: '#E2E8F0',
      ink: '#0F172A',
      onAccent: '#FFFFFF',
      primaryText: '#334155',
      secondaryText: '#1E293B',
      accentText: '#475569',
      headerBg: '#FFFFFF',
      headerInk: '#0F172A',
    },
    dark: {
      bg: '#0A0A0C',
      paper: '#16171B',
      active: '#1E2024',
      ink: '#F1F5F9',
      onAccent: '#0F172A',
      primaryText: '#CBD5E1',
      secondaryText: '#94A3B8',
      accentText: '#E2E8F0',
      headerBg: '#0A0A0C',
      headerInk: '#F1F5F9',
    },
  },
  sardonyx: {
    id: 'sardonyx',
    label: 'Sardonyx',
    primary: '#B45309',
    secondary: '#78350F',
    accent: '#D97706',
    light: {
      bg: '#FAF6EE',
      paper: '#FFFFFF',
      active: '#F3E9D8',
      ink: '#241808',
      onAccent: '#FFFFFF',
      primaryText: '#92400E',
      secondaryText: '#78350F',
      accentText: '#92400E',
      headerBg: '#FFFFFF',
      headerInk: '#241808',
    },
    dark: {
      bg: '#130F0A',
      paper: '#201811',
      active: '#2A2015',
      ink: '#FEF3C7',
      onAccent: '#FFFFFF',
      primaryText: '#FBBF24',
      secondaryText: '#FCD34D',
      accentText: '#F59E0B',
      headerBg: '#130F0A',
      headerInk: '#FEF3C7',
    },
  },
  classic: {
    id: 'classic',
    label: 'Classic',
    primary: '#7C3AED',
    secondary: '#6D28D9',
    accent: '#0D9488',
    light: {
      bg: '#F7F7FB',
      paper: '#FFFFFF',
      active: '#EBEBF5',
      ink: '#1A1A22',
      onAccent: '#FFFFFF',
      primaryText: '#6D28D9',
      secondaryText: '#5B21B6',
      accentText: '#0F766E',
      headerBg: '#FFFFFF',
      headerInk: '#1A1A22',
    },
    dark: {
      bg: '#121218',
      paper: '#242430',
      active: '#26262F',
      ink: '#ECECF2',
      onAccent: '#0F1115',
      primaryText: '#C4B5FD',
      secondaryText: '#DDD6FE',
      accentText: '#2DD4BF',
      headerBg: '#121218',
      headerInk: '#ECECF2',
    },
  },
})

/** Compute inline `--ui-*` CSS custom property map for a given palette and color mode. */
export function createUiThemeVars(
  paletteId: Exclude<UiBrandThemeId, 'brand'>,
  mode: 'light' | 'dark' = 'light',
): Record<string, string> {
  const palette = UI_BRAND_PALETTES[paletteId]
  const colors = palette[mode]
  return {
    '--ui-primary': mode === 'dark' ? colors.primaryText : palette.primary,
    '--ui-secondary': palette.secondary,
    '--ui-accent': mode === 'dark' && palette.darkAccent ? palette.darkAccent : palette.accent,
    '--ui-primary-text': colors.primaryText,
    '--ui-secondary-text': colors.secondaryText,
    '--ui-accent-text': colors.accentText,
    '--ui-bg': colors.bg,
    '--ui-surface-bg': colors.bg,
    '--ui-surface': colors.paper,
    '--ui-surface-paper': colors.paper,
    '--ui-surface-elevated': colors.paper,
    '--ui-surface-active': colors.active,
    '--ui-ink': colors.ink,
    '--ui-ink-primary': colors.ink,
    '--ui-on-accent': colors.onAccent,
    '--ui-header-bg': colors.headerBg,
    '--ui-header-ink': colors.headerInk,
  }
}
