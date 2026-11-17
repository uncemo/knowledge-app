/**
 * Camera math (MAP.md 5 and 6). The live camera is three shared values, screen = world * k + t.
 * The screen side talks in MapCamera terms ({cx, cy, k}: the world point at the centre of the
 * clear area between the overlays). Everything here is a worklet, so gestures can use it on the
 * UI thread.
 */
import type { MapCamera } from '../mapTypes';

export type Viewport = { w: number; h: number; top: number; bottom: number };
export type Bounds = { minX: number; minY: number; maxX: number; maxY: number };
export type Translate = { tx: number; ty: number; k: number };

/** Screen y of the middle of the clear area. */
export function clearMidY(v: Viewport): number {
  'worklet';
  const top = Math.min(v.top, v.h * 0.5);
  const bottom = Math.min(v.bottom, v.h - top - 40);
  return (top + v.h - Math.max(0, bottom)) / 2;
}

export function clearHeight(v: Viewport): number {
  'worklet';
  return Math.max(80, v.h - v.top - v.bottom);
}

export function toCamera(t: Translate, v: Viewport): MapCamera {
  'worklet';
  return { cx: (v.w / 2 - t.tx) / t.k, cy: (clearMidY(v) - t.ty) / t.k, k: t.k };
}

export function fromCamera(c: MapCamera, v: Viewport): Translate {
  'worklet';
  return { tx: v.w / 2 - c.cx * c.k, ty: clearMidY(v) - c.cy * c.k, k: c.k };
}

export function clamp(x: number, lo: number, hi: number): number {
  'worklet';
  return x < lo ? lo : x > hi ? hi : x;
}

/** Fit padding (pt): sides leave room for names that stick out past a bubble; top and bottom less. */
export const FIT_PAD_X = 72;
export const FIT_PAD_Y = 40;

/** The zoom that shows bounds b in the clear area (capped at 2, otherwise unclamped). */
export function fitZoom(b: Bounds, v: Viewport): number {
  'worklet';
  const bw = Math.max(1, b.maxX - b.minX);
  const bh = Math.max(1, b.maxY - b.minY);
  const w = Math.max(40, v.w - FIT_PAD_X * 2);
  const h = Math.max(40, clearHeight(v) - FIT_PAD_Y * 2);
  return Math.min(w / bw, h / bh, 2);
}

/**
 * Frame a focused page (fx, fy) and its neighbours (bounds b): the zoom that fits them, kept in
 * [kLo, kHi]; centred on the group, but never so far off that the page itself leaves the clear area.
 */
export function frameCamera(b: Bounds, fx: number, fy: number, v: Viewport, kLo: number, kHi: number): MapCamera {
  'worklet';
  const k = clamp(fitZoom(b, v), kLo, kHi);
  const halfW = Math.max(0, v.w / 2 - FIT_PAD_X) / k;
  const halfH = Math.max(0, clearHeight(v) / 2 - FIT_PAD_Y) / k;
  const cx = clamp((b.minX + b.maxX) / 2, fx - halfW, fx + halfW);
  const cy = clamp((b.minY + b.maxY) / 2, fy - halfH, fy + halfH);
  return { cx, cy, k };
}

export function fitCamera(b: Bounds, v: Viewport, kMin: number, kMax: number): MapCamera {
  'worklet';
  const k = clamp(fitZoom(b, v), kMin, kMax);
  return { cx: (b.minX + b.maxX) / 2, cy: (b.minY + b.maxY) / 2, k };
}

/** Keep the centre of the screen over the map (so it can never be lost off screen). */
export function clampTranslate(t: Translate, b: Bounds, v: Viewport): Translate {
  'worklet';
  const mid = clearMidY(v);
  const tx = clamp(t.tx, v.w / 2 - b.maxX * t.k, v.w / 2 - b.minX * t.k);
  const ty = clamp(t.ty, mid - b.maxY * t.k, mid - b.minY * t.k);
  return { tx, ty, k: t.k };
}

/** Zoom by `factor` around screen point (px, py), clamped to [kMin, kMax]. */
export function zoomAt(t: Translate, factor: number, px: number, py: number, kMin: number, kMax: number): Translate {
  'worklet';
  const k = clamp(t.k * factor, kMin, kMax);
  const f = k / t.k;
  return { tx: px - (px - t.tx) * f, ty: py - (py - t.ty) * f, k };
}

/**
 * A glide from one camera to another, in (cx, cy, log k). `bump` > 0 zooms out on the way
 * (log-zoom dips by `bump` at the middle), used for far jumps.
 */
export type Glide = { fx: number; fy: number; fl: number; tx: number; ty: number; tl: number; bump: number };

export function makeGlide(from: MapCamera, to: MapCamera, v: Viewport): Glide {
  'worklet';
  const fl = Math.log(from.k);
  const tl = Math.log(to.k);
  let bump = 0;
  // Far away (more than 3 screens at the current zoom): pull out so both ends are in view midway.
  const dxs = Math.abs(to.cx - from.cx);
  const dys = Math.abs(to.cy - from.cy);
  const far = Math.max(dxs * from.k, dys * from.k) > 3 * Math.max(v.w, v.h);
  if (far) {
    const kBoth = Math.min(v.w / Math.max(1, dxs), clearHeight(v) / Math.max(1, dys)) * 0.8;
    const lm = Math.log(Math.min(from.k, to.k, kBoth));
    bump = Math.max(0, (fl + tl) / 2 - lm);
  }
  return { fx: from.cx, fy: from.cy, fl, tx: to.cx, ty: to.cy, tl, bump };
}

/** The camera at eased progress p (0..1) of a glide. */
export function glideAt(g: Glide, p: number): MapCamera {
  'worklet';
  const lk = g.fl + (g.tl - g.fl) * p - g.bump * Math.sin(Math.PI * p);
  const k = Math.exp(lk);
  if (g.bump > 0) {
    // When zooming out on the way, move in world space mostly in the middle (zoomed out).
    const q = p <= 0.15 ? 0 : p >= 0.85 ? 1 : (p - 0.15) / 0.7;
    const s = q * q * (3 - 2 * q);
    return { cx: g.fx + (g.tx - g.fx) * s, cy: g.fy + (g.ty - g.fy) * s, k };
  }
  return { cx: g.fx + (g.tx - g.fx) * p, cy: g.fy + (g.ty - g.fy) * p, k };
}
