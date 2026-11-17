/**
 * Tap hit testing (MAP.md 5): one quadtree per tier of world positions, rebuilt per scene.
 * A tap hits the bubble it lands on. A near miss (within HIT_SLOP pt of one bubble's edge) counts
 * only when no other bubble is that close; otherwise the tap is on empty space and clears focus.
 */
import { quadtree, type Quadtree, type QuadtreeLeaf } from 'd3-quadtree';
import type { MapScene } from '../mapTypes';
import { HIT_SLOP, MIN_R_SELF, MIN_R_SMALL, nodeWorldR, type Lod } from './lod';

export type HitIndex = {
  trees: [Quadtree<number>, Quadtree<number>];
  /** Largest world radius per tier (to widen searches). */
  maxR: [number, number];
};

export function buildHitIndex(scene: MapScene): HitIndex {
  const { nodes } = scene.graph;
  const { x, y } = scene;
  const t0: number[] = [];
  const t1: number[] = [];
  const maxR: [number, number] = [0, 0];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    (n.tier === 0 ? t0 : t1).push(i);
    if (n.r > maxR[n.tier]) maxR[n.tier] = n.r;
  }
  const make = (ids: number[]) =>
    quadtree<number>()
      .x((i) => x[i])
      .y((i) => y[i])
      .addAll(ids);
  return { trees: [make(t0), make(t1)], maxR };
}

/** Visit every index stored within `rad` world units of (wx, wy) (box test; caller checks the circle). */
export function visitNear(tree: Quadtree<number>, wx: number, wy: number, rad: number, fn: (i: number) => void) {
  const x0 = wx - rad;
  const y0 = wy - rad;
  const x1 = wx + rad;
  const y1 = wy + rad;
  tree.visit((node, nx0, ny0, nx1, ny1) => {
    if (!node.length) {
      let leaf: QuadtreeLeaf<number> | undefined = node as QuadtreeLeaf<number>;
      while (leaf) {
        fn(leaf.data);
        leaf = leaf.next;
      }
    }
    return nx0 > x1 || ny0 > y1 || nx1 < x0 || ny1 < y0;
  });
}

/**
 * The node under a tap at world point (wx, wy) and zoom k, or -1. Small things count only when
 * drawn (k >= lod.smallIn), except a focused page's neighbours (`always`), which always count.
 */
export function hitTest(
  index: HitIndex,
  scene: MapScene,
  wx: number,
  wy: number,
  k: number,
  lod: Lod,
  always: ReadonlySet<number> | null,
): number {
  const { nodes } = scene.graph;
  const { x, y } = scene;
  const slop = HIT_SLOP / k;
  let inside = -1;
  let insideScore = Infinity;
  let near = -1;
  let nearCount = 0;
  const seen = new Set<number>();
  const consider = (i: number) => {
    if (seen.has(i)) return;
    seen.add(i);
    const n = nodes[i];
    if (n.tier === 1 && k < lod.smallIn && !always?.has(i)) return;
    const R = nodeWorldR(n, k);
    const d = Math.hypot(x[i] - wx, y[i] - wy);
    if (d <= R) {
      // Main pages sit on top of small things.
      const score = d / R - (n.tier === 0 ? 0.001 : 0);
      if (score < insideScore) {
        insideScore = score;
        inside = i;
      }
    } else if (d <= R + slop) {
      near = i;
      nearCount++;
    }
  };
  for (const tier of [0, 1] as const) {
    // A drawn radius is at most max(world radius, minimum screen radius / k).
    const rad = Math.max(index.maxR[tier], (tier === 0 ? MIN_R_SELF : MIN_R_SMALL) / k) + slop;
    visitNear(index.trees[tier], wx, wy, rad, consider);
  }
  if (always) for (const i of always) consider(i);
  if (inside >= 0) return inside;
  return nearCount === 1 ? near : -1;
}
