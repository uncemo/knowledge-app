/**
 * Map names (MAP.md 3 and 5).
 *
 * Which names show depends only on the zoom bucket and the focus, never on panning. Per bucket,
 * greedy placement in rank order with a quadtree of placed boxes, sized for the smallest zoom of
 * the bucket: zooming in inside the bucket only spreads names apart, so they never overlap.
 * The chosen names are drawn every frame on the UI thread, in screen space, by `drawLabels`.
 */
import {
  PaintStyle,
  Skia,
  StrokeJoin,
  useFont,
  type SkCanvas,
  type SkColor,
  type SkFont,
  type SkPaint,
  type SkTextBlob,
} from '@shopify/react-native-skia';
import { useMemo } from 'react';
import { quadtree, type Quadtree } from 'd3-quadtree';
import type { Theme } from '@/src/theme';
import type { MapGraph, MapScene } from '../mapTypes';
import type { Bounds } from './camera';
import { FIT_PAD_X, FIT_PAD_Y } from './camera';
import type { HitIndex } from './hit';
import { visitNear } from './hit';
import {
  K_WIDE_LABELS,
  LABEL_BOX_H,
  LABEL_BOX_H_WIDE,
  LABEL_CULL,
  LABEL_FOCUS_SIZE,
  LABEL_GAP,
  LABEL_HALO,
  LABEL_MAIN_SIZE,
  LABEL_PAD_X,
  LABEL_PAD_X_WIDE,
  LABEL_SMALL_SIZE,
  MIN_R_SELF,
  MIN_R_SMALL,
  bucketHigh,
  bucketLow,
  bucketMid,
  bucketShowsSmall,
  labelEligible,
  maxRadius,
  minRadius,
  nodeWorldR,
  type Lod,
} from './lod';

const INTER_700 = require('@expo-google-fonts/inter/700Bold/Inter_700Bold.ttf');
const INTER_600 = require('@expo-google-fonts/inter/600SemiBold/Inter_600SemiBold.ttf');
const INTER_500 = require('@expo-google-fonts/inter/500Medium/Inter_500Medium.ttf');

export type MapFonts = { main: SkFont; small: SkFont; focus: SkFont; self: SkFont };

/** Inter 600 12 pt (main), 500 11 pt (small things), 600 13 pt (focused), 700 12 pt (You). Null while loading. */
export function useMapFonts(): MapFonts | null {
  const main = useFont(INTER_600, LABEL_MAIN_SIZE);
  const small = useFont(INTER_500, LABEL_SMALL_SIZE);
  const focus = useFont(INTER_600, LABEL_FOCUS_SIZE);
  const self = useFont(INTER_700, LABEL_MAIN_SIZE);
  return useMemo(() => (main && small && focus && self ? { main, small, focus, self } : null), [main, small, focus, self]);
}

/** Label styles, index into the paints. */
export const STYLE_MAIN = 0;
export const STYLE_SMALL = 1;
export const STYLE_SELF = 2;
export const STYLE_FOCUS = 3;

/** Where a name sits around its bubble, tried in this order. */
export const SIDE_BELOW = 0;
export const SIDE_RIGHT = 1;
export const SIDE_ABOVE = 2;
export const SIDE_LEFT = 3;
const SIDES = [SIDE_BELOW, SIDE_RIGHT, SIDE_ABOVE, SIDE_LEFT];

/** The names to draw for one bucket (+ focus), as flat arrays the UI thread can read. */
export type LabelSet = {
  x: number[];
  y: number[];
  /** World radius, minimum and maximum screen radius of the bubble, and the extra ring (pt, You). */
  r: number[];
  m: number[];
  M: number[];
  ring: number[];
  /** Half the text width (pt). */
  hw: number[];
  /** Baseline offset from the top of the label box (pt). */
  inner: number[];
  side: number[];
  style: number[];
  blob: SkTextBlob[];
};

const newSet = (): LabelSet => ({ x: [], y: [], r: [], m: [], M: [], ring: [], hw: [], inner: [], side: [], style: [], blob: [] });
export const EMPTY_LABELS: LabelSet = newSet();

/**
 * Text measurements and blobs per graph and fonts, made lazily (one per node and font). It does
 * not depend on positions, so the scenes of a settling layout share it.
 */
export class LabelCache {
  private widths = new Map<string, number>();
  private blobs = new Map<string, SkTextBlob>();
  constructor(
    readonly graph: MapGraph,
    readonly fonts: MapFonts,
  ) {}

  fontFor(i: number, focused: boolean): SkFont {
    if (focused) return this.fonts.focus;
    const n = this.graph.nodes[i];
    if (n.is_self) return this.fonts.self;
    return n.tier === 0 ? this.fonts.main : this.fonts.small;
  }

  private key(i: number, focused: boolean) {
    return `${focused ? 'f' : this.graph.nodes[i].tier}${i}`;
  }

  width(i: number, focused: boolean): number {
    const key = this.key(i, focused);
    let w = this.widths.get(key);
    if (w === undefined) {
      const font = this.fontFor(i, focused);
      const label = this.graph.nodes[i].label;
      w = font.getGlyphWidths(font.getGlyphIDs(label)).reduce((a, b) => a + b, 0);
      this.widths.set(key, w);
    }
    return w;
  }

  blob(i: number, focused: boolean): SkTextBlob {
    const key = this.key(i, focused);
    let b = this.blobs.get(key);
    if (!b) {
      b = Skia.TextBlob.MakeFromText(this.graph.nodes[i].label, this.fontFor(i, focused));
      this.blobs.set(key, b);
    }
    return b;
  }

  /** Baseline offset from the top of the 15 pt label box (text centred in it). */
  inner(i: number, focused: boolean): number {
    const met = this.fontFor(i, focused).getMetrics();
    const textH = met.descent - met.ascent;
    return (LABEL_BOX_H - textH) / 2 - met.ascent;
  }

}

/** You wears a ring outside its bubble (gap + ring, pt); its name sits outside the ring. */
const SELF_RING = 5;

type Box = { x0: number; y0: number; x1: number; y1: number; cx: number; cy: number };

/**
 * The drawn label box relative to the bubble centre, in screen points, for a bubble of screen
 * radius R (ring included) and half text width hw. Text starts at x0 + LABEL_PAD_X; its baseline is
 * y0 + inner. Shared by the chooser and the per-frame drawing.
 */
export function sideBox(side: number, R: number, hw: number): { x0: number; y0: number } {
  'worklet';
  const w = 2 * hw + 2 * LABEL_PAD_X;
  const edge = R + LABEL_GAP - 1;
  if (side === SIDE_BELOW) return { x0: -w / 2, y0: edge };
  if (side === SIDE_ABOVE) return { x0: -w / 2, y0: -edge - LABEL_BOX_H };
  if (side === SIDE_RIGHT) return { x0: edge + 2 - LABEL_PAD_X, y0: -LABEL_BOX_H / 2 };
  return { x0: -(edge + 2 - LABEL_PAD_X) - w, y0: -LABEL_BOX_H / 2 };
}

/** Placed boxes, with a quadtree on their centres and the largest half sizes seen (to widen searches). */
class Boxes {
  private tree: Quadtree<Box> = quadtree<Box>()
    .x((b) => b.cx)
    .y((b) => b.cy);
  private hw = 0;
  private hh = 0;

  hits(b: Box): boolean {
    let hit = false;
    const qx0 = b.x0 - this.hw;
    const qx1 = b.x1 + this.hw;
    const qy0 = b.y0 - this.hh;
    const qy1 = b.y1 + this.hh;
    this.tree.visit((node, nx0, ny0, nx1, ny1) => {
      if (hit) return true;
      if (!node.length) {
        let leaf: { data: Box; next?: unknown } | undefined = node as { data: Box; next?: unknown };
        while (leaf) {
          const o = leaf.data;
          if (o.x0 < b.x1 && o.x1 > b.x0 && o.y0 < b.y1 && o.y1 > b.y0) {
            hit = true;
            return true;
          }
          leaf = leaf.next as typeof leaf;
        }
      }
      return nx0 > qx1 || ny0 > qy1 || nx1 < qx0 || ny1 < qy0;
    });
    return hit;
  }

  add(b: Box) {
    this.tree.add(b);
    this.hw = Math.max(this.hw, (b.x1 - b.x0) / 2);
    this.hh = Math.max(this.hh, (b.y1 - b.y0) / 2);
  }
}

/**
 * The collision box of node i's name on `side`, in world units at zoom k: the drawn box, grown by
 * `ex` / `ey` pt each side (more room when zoomed out) plus a 1 pt safety margin.
 */
function boxOf(cache: LabelCache, scene: MapScene, i: number, k: number, focused: boolean, side: number, ex: number, ey: number): Box {
  const n = cache.graph.nodes[i];
  const R = nodeWorldR(n, k) * k + (n.is_self ? SELF_RING : 0);
  const hw = cache.width(i, focused) / 2;
  const b = sideBox(side, R, hw);
  const w = 2 * hw + 2 * LABEL_PAD_X;
  const x0 = scene.x[i] + (b.x0 - ex - 1) / k;
  const x1 = scene.x[i] + (b.x0 + w + ex + 1) / k;
  const y0 = scene.y[i] + (b.y0 - ey - 1) / k;
  const y1 = scene.y[i] + (b.y0 + LABEL_BOX_H + ey + 1) / k;
  return { x0, x1, y0, y1, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
}

function circleHitsBox(cx: number, cy: number, r: number, b: Box) {
  const dx = cx < b.x0 ? b.x0 - cx : cx > b.x1 ? cx - b.x1 : 0;
  const dy = cy < b.y0 ? b.y0 - cy : cy > b.y1 ? cy - b.y1 : 0;
  return dx * dx + dy * dy < r * r;
}

function push(set: LabelSet, cache: LabelCache, scene: MapScene, i: number, focused: boolean, side: number) {
  const n = cache.graph.nodes[i];
  set.x.push(scene.x[i]);
  set.y.push(scene.y[i]);
  set.r.push(n.r);
  set.m.push(minRadius(n));
  set.M.push(maxRadius(n));
  set.ring.push(n.is_self ? SELF_RING : 0);
  set.hw.push(cache.width(i, focused) / 2);
  set.inner.push(cache.inner(i, focused));
  set.side.push(side);
  set.style.push(focused ? STYLE_FOCUS : n.is_self ? STYLE_SELF : n.tier === 0 ? STYLE_MAIN : STYLE_SMALL);
  set.blob.push(cache.blob(i, focused));
}

/**
 * Names for a bucket without focus: eligible nodes in rank order. Each tries below, right, above,
 * then left of its bubble, and takes the first spot that hits no placed name and no higher-ranked
 * visible bubble and stays inside the fit area (`fit` grown by the fit padding), so no name is
 * cut off at the screen edge when the whole map is shown. Zoomed out, names keep more room.
 */
export function chooseLabels(cache: LabelCache, scene: MapScene, hit: HitIndex, bucket: number, lod: Lod, fit: Bounds): LabelSet {
  const { nodes } = cache.graph;
  const kMid = bucketMid(bucket);
  const kLow = bucketLow(bucket);
  const showSmall = bucketShowsSmall(bucket, lod);
  const wide = kMid < K_WIDE_LABELS;
  const ex = wide ? LABEL_PAD_X_WIDE - LABEL_PAD_X : 0;
  const ey = wide ? (LABEL_BOX_H_WIDE - LABEL_BOX_H) / 2 : 0;
  const order = nodes.map((_, i) => i).sort((a, b) => nodes[a].rank - nodes[b].rank);
  const boxes = new Boxes();
  const set = newSet();
  // The padding in world units at the bucket's largest zoom (the smallest it gets in world units).
  const kHigh = bucketHigh(bucket);
  const area = {
    minX: fit.minX - (FIT_PAD_X - 2) / kHigh,
    maxX: fit.maxX + (FIT_PAD_X - 2) / kHigh,
    minY: fit.minY - (FIT_PAD_Y - 2) / kHigh,
    maxY: fit.maxY + (FIT_PAD_Y - 2) / kHigh,
  };
  const outside = (b: Box) => b.x0 < area.minX || b.x1 > area.maxX || b.y0 < area.minY || b.y1 > area.maxY;
  const maxR = [Math.max(hit.maxR[0], MIN_R_SELF / kLow), Math.max(hit.maxR[1], MIN_R_SMALL / kLow)];
  const covered = (i: number, b: Box) => {
    const rank = nodes[i].rank;
    let hitAny = false;
    for (const tier of showSmall ? [0, 1] : [0]) {
      if (hitAny) break;
      const rad = Math.max(b.x1 - b.x0, b.y1 - b.y0) / 2 + maxR[tier];
      visitNear(hit.trees[tier], b.cx, b.cy, rad, (j) => {
        if (hitAny || j === i || nodes[j].rank > rank) return;
        if (circleHitsBox(scene.x[j], scene.y[j], nodeWorldR(nodes[j], kLow), b)) hitAny = true;
      });
    }
    return hitAny;
  };
  for (const i of order) {
    if (!labelEligible(nodes[i], kMid, lod)) continue;
    for (const side of SIDES) {
      const b = boxOf(cache, scene, i, kLow, false, side, ex, ey);
      if (outside(b) || boxes.hits(b) || covered(i, b)) continue;
      boxes.add(b);
      push(set, cache, scene, i, false, side);
      break;
    }
  }
  return set;
}

/**
 * Names while focused: the focused page always (below), then its neighbours by rank, each in the
 * first of the four spots that covers no other name and no highlighted bubble.
 */
export function chooseFocusLabels(cache: LabelCache, scene: MapScene, bucket: number, focus: number, neighbours: number[]): LabelSet {
  const { nodes } = cache.graph;
  const kLow = bucketLow(bucket);
  const set = newSet();
  const boxes = new Boxes();
  boxes.add(boxOf(cache, scene, focus, kLow, true, SIDE_BELOW, 0, 0));
  push(set, cache, scene, focus, true, SIDE_BELOW);
  const shown = [focus, ...neighbours];
  const order = [...neighbours].sort((a, b) => nodes[a].rank - nodes[b].rank);
  for (const i of order) {
    for (const side of SIDES) {
      const b = boxOf(cache, scene, i, kLow, false, side, 0, 0);
      if (boxes.hits(b)) continue;
      let covered = false;
      for (const j of shown) {
        if (j === i) continue;
        if (circleHitsBox(scene.x[j], scene.y[j], nodeWorldR(nodes[j], kLow), b)) {
          covered = true;
          break;
        }
      }
      if (covered) continue;
      boxes.add(b);
      push(set, cache, scene, i, false, side);
      break;
    }
  }
  return set;
}

/** Paints for the label styles, plus the halo. Index = style. */
export type LabelPaints = { fills: SkPaint[]; halo: SkPaint };

export function labelPaints(t: Theme): LabelPaints {
  const fillOf = (c: string) => {
    const p = Skia.Paint();
    p.setAntiAlias(true);
    p.setColor(Skia.Color(c));
    return p;
  };
  const halo = Skia.Paint();
  halo.setAntiAlias(true);
  halo.setColor(Skia.Color(t.colors.bg) as SkColor);
  halo.setStyle(PaintStyle.Stroke);
  halo.setStrokeWidth(LABEL_HALO * 2);
  halo.setStrokeJoin(StrokeJoin.Round);
  return {
    fills: [fillOf(t.colors.text), fillOf(t.colors.textMuted), fillOf(t.colors.text), fillOf(t.colors.text)],
    halo,
  };
}

/** Draw the chosen names whose anchor is on screen (+ margin). Runs every frame on the UI thread. */
export function drawLabels(
  canvas: SkCanvas,
  set: LabelSet,
  paints: LabelPaints,
  tx: number,
  ty: number,
  k: number,
  w: number,
  h: number,
) {
  'worklet';
  const n = set.x.length;
  for (let i = 0; i < n; i++) {
    const sx = set.x[i] * k + tx;
    const sy = set.y[i] * k + ty;
    if (sx < -LABEL_CULL || sx > w + LABEL_CULL || sy < -LABEL_CULL || sy > h + LABEL_CULL) continue;
    const rs = set.r[i] * k;
    const R = (rs < set.m[i] ? set.m[i] : rs > set.M[i] ? set.M[i] : rs) + set.ring[i];
    const b = sideBox(set.side[i], R, set.hw[i]);
    const bx = sx + b.x0 + LABEL_PAD_X;
    const by = sy + b.y0 + set.inner[i];
    canvas.drawTextBlob(set.blob[i], bx, by, paints.halo);
    canvas.drawTextBlob(set.blob[i], bx, by, paints.fills[set.style[i]]);
  }
}
