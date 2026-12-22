import { Platform, TextStyle, ViewStyle } from 'react-native';

// Same design tokens as the PB Exchange staff app (apps/android-app/src/theme.ts).
//
// Light / Dark mode (Profile → Appearance): `colors`, `font` and `STATUS_COLORS` are filled from
// the palette in force, and every screen's styles are built through themedStyles(), so they are
// rebuilt when the mode changes. The navy brand (header cards, tab bar, buttons) and white text on
// it stay the same in both modes; only the page, cards, borders and text around them change.
export type ThemeMode = 'light' | 'dark';

const lightColors = {
  navy: '#152847',
  navyDark: '#0F1D35',
  canvas: '#F4F6F9',
  surface: '#FFFFFF',
  surfaceMuted: '#F7F7F8',
  border: '#E3E6EC',
  divider: '#ECEEF2',
  text: '#1F2937',
  textMuted: '#6B7280',
  textFaint: '#9CA3AF',
  coral: '#E76F51',
  crimson: '#D90429',
  cyan: '#0284C7',
  amber: '#F59E0B',
  amberSoft: '#FEF3C7',
  green: '#059669',
  greenSoft: '#D1FAE5',
  red: '#DC2626',
  redSoft: '#FEE2E2',
  blue: '#1D4ED8',
  white: '#FFFFFF',
  overlay: 'rgba(15,29,53,0.55)',
  // navy used as a text / icon / outline colour on a card (light: navy, dark: a light blue)
  accent: '#152847',
};

type Palette = typeof lightColors;

const darkColors: Palette = {
  navy: '#1E3A6B',
  navyDark: '#0F1D35',
  canvas: '#0B1220',
  surface: '#141C2B',
  surfaceMuted: '#1A2333',
  border: '#2A3548',
  divider: '#232D3E',
  text: '#E5E7EB',
  textMuted: '#9CA3AF',
  textFaint: '#6B7280',
  coral: '#F4845F',
  crimson: '#F43F5E',
  cyan: '#38BDF8',
  amber: '#FBBF24',
  amberSoft: '#3A2E10',
  green: '#34D399',
  greenSoft: '#0F3B2E',
  red: '#F87171',
  redSoft: '#3B1518',
  blue: '#60A5FA',
  white: '#FFFFFF',
  overlay: 'rgba(0,0,0,0.65)',
  accent: '#A5BFEA',
};

let mode: ThemeMode = 'light';
let version = 0;

export const colors: Palette = { ...lightColors };

export const isDark = () => mode === 'dark';
// A colour written straight into a style: its light value, or its dark value in Dark mode
export const dk = (light: string, dark: string) => (mode === 'dark' ? dark : light);

export const radius = { sm: 8, md: 12, lg: 16, pill: 999 };
export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24 };

export const shadow: ViewStyle = Platform.select<ViewStyle>({
  ios: { shadowColor: '#0F1D35', shadowOpacity: 0.08, shadowRadius: 8, shadowOffset: { width: 0, height: 3 } },
  default: { elevation: 3 },
}) as ViewStyle;

const makeFont = () => ({
  title: { fontSize: 22, fontWeight: '600', letterSpacing: 0.5, color: colors.white } as TextStyle,
  h1: { fontSize: 20, fontWeight: '600', letterSpacing: 0.4, color: colors.text, textTransform: 'uppercase' } as TextStyle,
  h2: { fontSize: 16, fontWeight: '600', letterSpacing: 0.3, color: colors.text, textTransform: 'uppercase' } as TextStyle,
  body: { fontSize: 14, color: colors.text } as TextStyle,
  small: { fontSize: 12, color: colors.textMuted } as TextStyle,
  label: { fontSize: 12, fontWeight: '600', letterSpacing: 0.4, textTransform: 'uppercase', color: colors.textMuted } as TextStyle,
});

const makeStatusColors = (): Record<string, { bg: string; fg: string }> => ({
  PENDING: { bg: colors.amberSoft, fg: dk('#92400E', '#FCD34D') },
  PROCESSING: { bg: dk('#DBEAFE', '#172B4D'), fg: dk('#1E40AF', '#93C5FD') },
  ACCEPTED: { bg: colors.greenSoft, fg: dk('#065F46', '#6EE7B7') },
  REJECTED: { bg: colors.redSoft, fg: dk('#991B1B', '#FCA5A5') },
  CANCELLED: { bg: dk('#F1F5F9', '#1F2937'), fg: dk('#475569', '#CBD5E1') },
});

export const font = makeFont();
export const STATUS_COLORS = makeStatusColors();

// Switches the palette in place (every `colors.x` read from now on gets the new value)
export function applyTheme(next: ThemeMode) {
  if (next === mode) return;
  mode = next;
  version += 1;
  Object.assign(colors, next === 'dark' ? darkColors : lightColors);
  Object.assign(font, makeFont());
  Object.assign(STATUS_COLORS, makeStatusColors());
}

// A screen's StyleSheet, built from the colours in force and rebuilt after the mode changes.
// Used exactly like the object StyleSheet.create returns: `styles.card`.
export function themedStyles<T extends object>(factory: () => T): T {
  let built = factory();
  let builtFor = version;
  return new Proxy({} as T, {
    get(_t, key) {
      if (builtFor !== version) { built = factory(); builtFor = version; }
      return (built as Record<string | symbol, unknown>)[key];
    },
  });
}
