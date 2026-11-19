import { StyleSheet, type TextStyle } from 'react-native';

/** Colour tokens from docs/app/DESIGN.md section 3. */
export type Palette = {
  bg: string;
  surface: string;
  surfaceAlt: string;
  border: string;
  text: string;
  textMuted: string;
  textFaint: string;
  accent: string;
  accentSoft: string;
  onAccent: string;
  danger: string;
  dangerSoft: string;
  success: string;
  warning: string;
  warningSoft: string;
};

export const light: Palette = {
  bg: '#F7F7F5',
  surface: '#FFFFFF',
  surfaceAlt: '#F0F0EC',
  border: '#E4E4DF',
  text: '#1A1A18',
  textMuted: '#5F5F5A',
  textFaint: '#6E6E68',
  accent: '#3B5BDB',
  accentSoft: '#E8EDFC',
  onAccent: '#FFFFFF',
  danger: '#C2410C',
  dangerSoft: '#FCEDE5',
  success: '#2F855A',
  warning: '#9A6B00',
  warningSoft: '#FBF3DC',
};

export const dark: Palette = {
  bg: '#0F0F0E',
  surface: '#1A1A19',
  surfaceAlt: '#232321',
  border: '#2E2E2B',
  text: '#EDEDEA',
  textMuted: '#A3A39E',
  textFaint: '#8C8C85',
  accent: '#8EA2F2',
  accentSoft: '#1F2747',
  onAccent: '#0F0F0E',
  danger: '#F28B5B',
  dangerSoft: '#3A2117',
  success: '#6BCB8F',
  warning: '#E0B054',
  warningSoft: '#33290F',
};

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
  xxxl: 48,
  /** Screen side gutter. */
  gutter: 16,
  /** Between sections. */
  section: 24,
} as const;

export const radii = {
  sm: 8,
  md: 12,
  lg: 16,
  pill: 999,
} as const;

export const sizes = {
  /** Minimum touch target. */
  touch: 44,
  chip: 32,
  /** Max content width on web and iPad, centred. */
  maxContent: 680,
  hairline: StyleSheet.hairlineWidth,
} as const;

export type TypeVariant =
  | 'largeTitle'
  | 'title'
  | 'titleSmall'
  | 'headline'
  | 'body'
  | 'callout'
  | 'subhead'
  | 'footnote'
  | 'caption';

export const type: Record<TypeVariant, TextStyle> = {
  largeTitle: { fontSize: 30, lineHeight: 36, fontWeight: '700' },
  title: { fontSize: 22, lineHeight: 28, fontWeight: '600' },
  titleSmall: { fontSize: 18, lineHeight: 24, fontWeight: '600' },
  headline: { fontSize: 17, lineHeight: 22, fontWeight: '600' },
  body: { fontSize: 16, lineHeight: 22, fontWeight: '400' },
  callout: { fontSize: 15, lineHeight: 20, fontWeight: '400' },
  subhead: { fontSize: 14, lineHeight: 19, fontWeight: '400' },
  footnote: { fontSize: 13, lineHeight: 18, fontWeight: '400' },
  caption: { fontSize: 12, lineHeight: 16, fontWeight: '600' },
};

/** Dynamic Type stays on, capped so layouts do not break. */
export const maxFontSizeMultiplier = 1.4;

export const motion = {
  fast: 150,
  normal: 200,
  slow: 220,
  /** New turns and cards rise this far as they fade in. */
  rise: 8,
} as const;
