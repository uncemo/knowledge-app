/** A name drawn into pixels (RGBA, not premultiplied), ready to become a texture. Browser version. */
export type LabelPixels = { data: Uint8Array; w: number; h: number };
/** On web a font is a CSS font string and its size in pixels. */
export type LabelFont = { css: string; size: number };
export type LabelStyle = { font: LabelFont; color: string; halo: string };

const HALO = 0.28;
let ctx: CanvasRenderingContext2D | null = null;

export function rasterLabel(text: string, style: LabelStyle): LabelPixels | null {
  if (typeof document === 'undefined') return null;
  if (!ctx) ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  const { size, css } = style.font;
  ctx.font = css;
  const pad = Math.ceil(size * HALO) + 2;
  const w = Math.min(1024, Math.ceil(ctx.measureText(text).width) + pad * 2);
  const h = Math.ceil(size * 1.3) + pad * 2;
  const canvas = ctx.canvas;
  canvas.width = w;
  canvas.height = h;
  ctx.font = css; // resizing resets the context
  ctx.clearRect(0, 0, w, h);
  const baseline = pad + size * 0.98;
  ctx.lineJoin = 'round';
  ctx.lineWidth = size * HALO;
  ctx.strokeStyle = style.halo;
  ctx.strokeText(text, pad, baseline);
  ctx.fillStyle = style.color;
  ctx.fillText(text, pad, baseline);
  const img = ctx.getImageData(0, 0, w, h);
  return { data: new Uint8Array(img.data.buffer.slice(0)), w, h };
}
