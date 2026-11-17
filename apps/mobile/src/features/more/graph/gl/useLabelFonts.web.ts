import { useEffect, useState } from 'react';
import { PixelRatio } from 'react-native';
import type { EngineFonts } from './engine';

export const NAME_PT = { main: 13, small: 11, self: 14, focus: 15, islandBig: 19, island: 15, islandSmall: 12 };

const STACK = 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

/** Browser version: CSS fonts, ready once the page's fonts have loaded. */
export function useLabelFonts(): EngineFonts | null {
  const [fonts, setFonts] = useState<EngineFonts | null>(null);
  useEffect(() => {
    const pr = PixelRatio.get();
    const f = (weight: number, pt: number) => ({ css: `${weight} ${pt * pr}px ${STACK}`, size: pt * pr });
    // On web the engine's raster is rasterLabel.web.ts, which takes these CSS fonts.
    const make = () =>
      setFonts({
        main: f(600, NAME_PT.main),
        small: f(500, NAME_PT.small),
        self: f(700, NAME_PT.self),
        focus: f(700, NAME_PT.focus),
        islandBig: f(700, NAME_PT.islandBig),
        island: f(700, NAME_PT.island),
        islandSmall: f(600, NAME_PT.islandSmall),
      } as unknown as EngineFonts);
    const ready = typeof document !== 'undefined' ? document.fonts?.ready : undefined;
    if (ready) void ready.then(make);
    else make();
  }, []);
  return fonts;
}
