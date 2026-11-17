/**
 * Level of detail for the map (MAP.md 3 and 4): zoom thresholds, zoom buckets, minimum on-screen
 * sizes and opacities. Everything here is plain math, usable from worklets.
 */
import type { MapNode } from '../mapTypes';

/** Largest zoom (screen points per world unit). */
export const K_MAX = 3;
/** Smallest zoom ever allowed, whatever the map size. */
export const K_FLOOR = 0.02;

/** Below this, only well-connected main pages get names. */
export const K_SOME_NAMES = 0.35;
/** Small things start to fade in here... */
export const K_SMALL_IN = 0.75;
/** ...and are fully drawn here. */
export const K_SMALL_FULL = 0.9;
/** From here, every small thing that fits gets a name. */
export const K_ALL_NAMES = 1.6;
/** Maps with fewer pages than this show small things (and all names) from their fit zoom. */
export const SMALL_MAP_PAGES = 300;

/**
 * The zoom thresholds that depend on the map (MAP.md 4). Big maps use the constants above; small
 * maps bring small things and names in earlier, so a map that fits on one screen is not mostly
 * hidden.
 */
export type Lod = { smallIn: number; smallFull: number; allNames: number };
export const LOD_BIG: Lod = { smallIn: K_SMALL_IN, smallFull: K_SMALL_FULL, allNames: K_ALL_NAMES };

export function lodFor(pages: number, fitK: number): Lod {
  if (pages >= SMALL_MAP_PAGES || !(fitK > 0)) return LOD_BIG;
  const smallIn = Math.min(K_SMALL_IN, fitK * 0.8);
  const smallFull = Math.max(smallIn + 0.01, Math.min(K_SMALL_FULL, fitK));
  return { smallIn, smallFull, allNames: Math.min(K_ALL_NAMES, smallFull) };
}

/** On-screen bubble radius in points: never smaller than the minimum, never bigger than the maximum. */
export const MIN_R_SELF = 9;
export const MIN_R_MAIN = 4;
export const MIN_R_SMALL = 2.5;
/** Like a city map, markers keep about the same size when zoomed in and the space between grows. */
export const MAX_R_SELF = 16;
export const MAX_R_MAIN = 14;
export const MAX_R_SMALL = 9;
/** A glyph is drawn inside a bubble whose screen radius is at least this (main pages and You / small things). */
export const GLYPH_MIN_R = 10;
export const GLYPH_MIN_R_SMALL = 8;
/** Glyph size = this x screen radius (the 24-unit glyph grid spans it). */
export const GLYPH_SCALE = 1.1;

/** Outline widths (points) in the background colour, separating overlapping bubbles. */
export const OUTLINE_MAIN = 1.5;
export const OUTLINE_SMALL = 1;

/** Lines: width in points. Opacity depends on the zoom (`lineAlpha`). */
export const LINE_W = 0.5;
/** Extra line opacity in dark mode. */
export const LINE_ALPHA_DARK_PLUS = 0.04;
/** Lines from the focused page to its neighbours (opacity drops for pages with many lines: `focusLineAlpha`). */
export const FOCUS_LINE_W = 1.25;
export const FOCUS_LINE_ALPHA = 0.55;
/** Small things' fill opacity; main pages in light mode are mixed this far toward the background. */
export const SMALL_ALPHA = 0.7;
export const MAIN_MIX_LIGHT = 0.2;
/** Ring around the focused bubble: width, and gap from the bubble. */
export const FOCUS_RING_W = 2.5;
export const FOCUS_RING_GAP = 3;
/** Base layers while a page is focused. */
export const DIM_LIGHT = 0.12;
export const DIM_DARK = 0.15;

/** Labels: font sizes, gap under the bubble, halo, box padding and height (points). */
export const LABEL_MAIN_SIZE = 12;
export const LABEL_SMALL_SIZE = 11;
export const LABEL_FOCUS_SIZE = 13;
export const LABEL_GAP = 3;
export const LABEL_HALO = 3;
export const LABEL_PAD_X = 4;
export const LABEL_BOX_H = 15;
/** Zoomed out (below K_WIDE_LABELS), names keep more room around them, so the edge of the map is not crowded. */
export const K_WIDE_LABELS = 0.75;
export const LABEL_PAD_X_WIDE = 10;
export const LABEL_BOX_H_WIDE = 22;
/** Labels whose anchor is this far outside the screen are not drawn. */
export const LABEL_CULL = 100;

/** A tap this close (pt) outside a bubble still hits it, when no other bubble is that close. */
export const HIT_SLOP = 8;

/** Timings (ms). */
export const FADE_MS = 200;
export const FADE_MS_REDUCED = 150;
export const FRESH_MS = 220;
export const DOUBLE_TAP_MS = 250;
export const FIT_MS = 360;
export const FLY_MS = 450;
/** Focusing frames the page and its neighbours at a zoom in this range. */
export const FRAME_K_MIN = 0.6;
export const FRAME_K_MAX = 2;

/** Zoom bucket: steps of about 19% (MAP.md 5). Pictures are re-recorded only when it changes. */
export function bucketOf(k: number): number {
  'worklet';
  // `|| 0` turns -0 into 0 (they differ for React state).
  return Math.round(Math.log2(k) * 4) || 0;
}

/** The zoom in the middle of a bucket. */
export function bucketMid(b: number): number {
  return Math.pow(2, b / 4);
}

/** The smallest zoom in a bucket. */
export function bucketLow(b: number): number {
  return Math.pow(2, (b - 0.5) / 4);
}

/** The largest zoom in a bucket. */
export function bucketHigh(b: number): number {
  return Math.pow(2, (b + 0.5) / 4);
}

/** Opacity of small things (tier 1) and their lines at zoom k. */
export function smallOpacity(k: number, lod: Lod): number {
  'worklet';
  const u = (k - lod.smallIn) / (lod.smallFull - lod.smallIn);
  return u <= 0 ? 0 : u >= 1 ? 1 : u;
}

/** True when tier 1 can be on screen anywhere inside bucket b (so its layers must be recorded). */
export function bucketShowsSmall(b: number, lod: Lod): boolean {
  return bucketHigh(b) >= lod.smallIn;
}

/** How small things are drawn in bucket b: hidden, fading (needs a layer), or fully shown. */
export function smallMode(b: number, lod: Lod): 'none' | 'fade' | 'full' {
  if (bucketHigh(b) < lod.smallIn) return 'none';
  if (bucketLow(b) >= lod.smallFull) return 'full';
  return 'fade';
}

/** Base line opacity at zoom k: faint when zoomed out, a little stronger close up. */
export function lineAlpha(k: number, dark: boolean): number {
  const a = k < K_SOME_NAMES ? 0.07 : k < K_SMALL_FULL ? 0.1 : 0.16;
  return a + (dark ? LINE_ALPHA_DARK_PLUS : 0);
}

/** Opacity of a focused page's lines: lower for pages with many lines (You), so they do not burst. */
export function focusLineAlpha(neighbours: number): number {
  return Math.min(FOCUS_LINE_ALPHA, 4 / Math.sqrt(Math.max(1, neighbours)));
}

type SizeOf = Pick<MapNode, 'is_self' | 'tier'>;

/** Minimum screen radius for a node. */
export function minRadius(n: SizeOf): number {
  'worklet';
  return n.is_self ? MIN_R_SELF : n.tier === 0 ? MIN_R_MAIN : MIN_R_SMALL;
}

/** Maximum screen radius for a node. */
export function maxRadius(n: SizeOf): number {
  'worklet';
  return n.is_self ? MAX_R_SELF : n.tier === 0 ? MAX_R_MAIN : MAX_R_SMALL;
}

/** Screen radius (points) of a bubble with world radius r, minimum m and maximum M at zoom k. */
export function screenRadius(r: number, m: number, M: number, k: number): number {
  'worklet';
  const s = r * k;
  return s < m ? m : s > M ? M : s;
}

/** Screen radius of node n at zoom k. */
export function nodeScreenR(n: SizeOf & { r: number }, k: number): number {
  'worklet';
  return screenRadius(n.r, minRadius(n), maxRadius(n), k);
}

/** The same in world units. */
export function nodeWorldR(n: SizeOf & { r: number }, k: number): number {
  'worklet';
  return nodeScreenR(n, k) / k;
}

/** Glyph threshold for a node. */
export function glyphMinR(n: SizeOf): number {
  return n.tier === 0 || n.is_self ? GLYPH_MIN_R : GLYPH_MIN_R_SMALL;
}

/**
 * Whether a node may get a name at zoom k (before collisions), MAP.md 4. `k` is the middle of
 * the bucket, so the set is stable within a bucket.
 */
export function labelEligible(n: MapNode, k: number, lod: Lod): boolean {
  if (n.is_self) return true;
  if (n.tier === 0) return k >= K_SOME_NAMES || n.degree >= 3;
  if (k < lod.smallFull) return false;
  if (k < lod.allNames) return n.degree >= 3;
  return true;
}

/** Smallest zoom: a bit further out than the whole map, at most 1 and at least K_FLOOR. */
export function kMinFor(fitK: number): number {
  'worklet';
  return Math.max(K_FLOOR, Math.min(fitK * 0.7, 1));
}
