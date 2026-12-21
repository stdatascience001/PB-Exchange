import { Platform, TextStyle, ViewStyle } from 'react-native';

// Same design tokens as the PB Exchange staff app (apps/android-app/src/theme.ts)
export const colors = {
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
};

export const radius = { sm: 8, md: 12, lg: 16, pill: 999 };
export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24 };

export const shadow: ViewStyle = Platform.select<ViewStyle>({
  ios: { shadowColor: '#0F1D35', shadowOpacity: 0.08, shadowRadius: 8, shadowOffset: { width: 0, height: 3 } },
  default: { elevation: 3 },
}) as ViewStyle;

export const font = {
  title: { fontSize: 22, fontWeight: '700', letterSpacing: 0.5, color: colors.white } as TextStyle,
  h1: { fontSize: 20, fontWeight: '700', letterSpacing: 0.4, color: colors.text, textTransform: 'uppercase' } as TextStyle,
  h2: { fontSize: 16, fontWeight: '700', letterSpacing: 0.3, color: colors.text, textTransform: 'uppercase' } as TextStyle,
  body: { fontSize: 14, color: colors.text } as TextStyle,
  small: { fontSize: 12, color: colors.textMuted } as TextStyle,
  label: { fontSize: 12, fontWeight: '700', letterSpacing: 0.4, textTransform: 'uppercase', color: colors.textMuted } as TextStyle,
};

export const STATUS_COLORS: Record<string, { bg: string; fg: string }> = {
  PENDING: { bg: colors.amberSoft, fg: '#92400E' },
  PROCESSING: { bg: '#DBEAFE', fg: '#1E40AF' },
  ACCEPTED: { bg: colors.greenSoft, fg: '#065F46' },
  REJECTED: { bg: colors.redSoft, fg: '#991B1B' },
  CANCELLED: { bg: '#F1F5F9', fg: '#475569' },
};
