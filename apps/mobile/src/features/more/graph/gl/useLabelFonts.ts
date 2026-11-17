import { useMemo } from 'react';
import { PixelRatio } from 'react-native';
import { useFont } from '@shopify/react-native-skia';
import type { EngineFonts } from './engine';

const INTER_700 = require('@expo-google-fonts/inter/700Bold/Inter_700Bold.ttf');
const INTER_600 = require('@expo-google-fonts/inter/600SemiBold/Inter_600SemiBold.ttf');
const INTER_500 = require('@expo-google-fonts/inter/500Medium/Inter_500Medium.ttf');

/** Sizes of the names in points: main pages, small things, You, and the page in focus. */
export const NAME_PT = { main: 13, small: 11, self: 14, focus: 15, islandBig: 19, island: 15, islandSmall: 12 };

/** The fonts names are drawn with, sized in pixels so they are sharp. Null while loading. */
export function useLabelFonts(): EngineFonts | null {
  const pr = PixelRatio.get();
  const main = useFont(INTER_600, NAME_PT.main * pr);
  const small = useFont(INTER_500, NAME_PT.small * pr);
  const self = useFont(INTER_700, NAME_PT.self * pr);
  const focus = useFont(INTER_700, NAME_PT.focus * pr);
  const islandBig = useFont(INTER_700, NAME_PT.islandBig * pr);
  const island = useFont(INTER_700, NAME_PT.island * pr);
  const islandSmall = useFont(INTER_600, NAME_PT.islandSmall * pr);
  return useMemo(
    () =>
      main && small && self && focus && islandBig && island && islandSmall
        ? { main, small, self, focus, islandBig, island, islandSmall }
        : null,
    [main, small, self, focus, islandBig, island, islandSmall],
  );
}
