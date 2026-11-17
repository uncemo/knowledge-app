import { AlphaType, ColorType, PaintStyle, Skia, StrokeJoin, type SkFont } from '@shopify/react-native-skia';

/** A name drawn into pixels (RGBA, not premultiplied), ready to become a texture. */
export type LabelPixels = { data: Uint8Array; w: number; h: number };
export type LabelFont = SkFont;
export type LabelStyle = { font: LabelFont; color: string; halo: string };

/** Halo around the letters, so a name stays readable over lines and bubbles. */
const HALO = 0.28;

/** Draw `text` (sizes in pixels). Returns null if the surface could not be made. */
export function rasterLabel(text: string, style: LabelStyle): LabelPixels | null {
  const { font } = style;
  const size = font.getSize();
  const pad = Math.ceil(size * HALO) + 2;
  const w = Math.min(1024, Math.ceil(font.measureText(text).width) + pad * 2);
  const h = Math.ceil(size * 1.3) + pad * 2;
  const surface = Skia.Surface.Make(w, h);
  if (!surface) return null;
  const canvas = surface.getCanvas();
  canvas.clear(Skia.Color('transparent'));
  const baseline = pad + size * 0.98;
  const halo = Skia.Paint();
  halo.setAntiAlias(true);
  halo.setColor(Skia.Color(style.halo));
  halo.setStyle(PaintStyle.Stroke);
  halo.setStrokeWidth(size * HALO);
  halo.setStrokeJoin(StrokeJoin.Round);
  canvas.drawText(text, pad, baseline, halo, font);
  const fill = Skia.Paint();
  fill.setAntiAlias(true);
  fill.setColor(Skia.Color(style.color));
  canvas.drawText(text, pad, baseline, fill, font);
  surface.flush();
  const image = surface.makeImageSnapshot();
  const px = image.readPixels(0, 0, { width: w, height: h, colorType: ColorType.RGBA_8888, alphaType: AlphaType.Unpremul });
  image.dispose?.();
  surface.dispose?.();
  if (!px || !(px instanceof Uint8Array)) return null;
  return { data: px, w, h };
}
