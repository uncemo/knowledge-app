import { useMemo } from 'react';
import { useColorScheme } from 'react-native';
import { kindInfo, type KindInfo } from './kinds';
import { dark, light, maxFontSizeMultiplier, motion, radii, sizes, spacing, type, type Palette } from './tokens';

export type Theme = {
  scheme: 'light' | 'dark';
  colors: Palette;
  spacing: typeof spacing;
  radii: typeof radii;
  sizes: typeof sizes;
  type: typeof type;
  motion: typeof motion;
  maxFontSizeMultiplier: number;
  /** Colours, icon and label for an object type. */
  kind: (type: string) => KindInfo;
};

export function makeTheme(scheme: 'light' | 'dark'): Theme {
  const colors = scheme === 'dark' ? dark : light;
  return {
    scheme,
    colors,
    spacing,
    radii,
    sizes,
    type,
    motion,
    maxFontSizeMultiplier,
    kind: (t: string) => kindInfo(t, scheme, colors.textMuted),
  };
}

const lightTheme = makeTheme('light');
const darkTheme = makeTheme('dark');

/** The current theme, following the system appearance. */
export function useTheme(): Theme {
  const scheme = useColorScheme() === 'dark' ? 'dark' : 'light';
  return useMemo(() => (scheme === 'dark' ? darkTheme : lightTheme), [scheme]);
}

export { dark, light, maxFontSizeMultiplier, motion, radii, sizes, spacing, type };
export type { Palette, TypeVariant } from './tokens';
export { KINDS, kindInfo, typeWord, type IconName, type KindInfo } from './kinds';
