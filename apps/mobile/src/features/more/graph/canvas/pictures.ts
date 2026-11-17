/**
 * The map's layers as Skia pictures (MAP.md 5).
 *
 * Geometry is built once per scene and never depends on the zoom:
 * - lines: one path per (tier, fresh), built from one SVG string (one JSI call);
 * - bubbles: grouped by (tier, kind, world radius, fresh); each group is ONE path of zero-length
 *   segments, stroked with round caps, so its dots can take any on-screen size (the minimum radii)
 *   without rebuilding anything;
 * - glyphs: one path per bubble group, built when a zoom first needs it at that world size
 *   (bubbles have a maximum screen size, so the glyph size follows the zoom once capped).
 * Lines to You and the Assistant are left out of the base layers (they would make a starburst
 * over the whole map); they show only when one of them is focused.
 * Recording a bucket is then a few dozen drawPath calls.
 */
import {
  FillType,
  PaintStyle,
  Skia,
  StrokeCap,
  StrokeJoin,
  createPicture,
  type SkColor,
  type SkPaint,
  type SkPath,
  type SkPicture,
} from '@shopify/react-native-skia';
import type { Theme } from '@/src/theme';
import { glyphFor } from '../glyphs';
import type { MapNode, MapScene } from '../mapTypes';
import {
  DIM_DARK,
  DIM_LIGHT,
  FOCUS_LINE_W,
  FOCUS_RING_GAP,
  FOCUS_RING_W,
  GLYPH_SCALE,
  LINE_W,
  MAIN_MIX_LIGHT,
  OUTLINE_MAIN,
  OUTLINE_SMALL,
  SMALL_ALPHA,
  bucketMid,
  bucketShowsSmall,
  focusLineAlpha,
  glyphMinR,
  lineAlpha,
  nodeWorldR,
  type Lod,
} from './lod';

/** Pictures need explicit bounds (the default starts at 0,0 and would cut negative world space). */
const WORLD = { x: -2_000_000, y: -2_000_000, width: 4_000_000, height: 4_000_000 };

const n1 = (v: number) => Math.round(v * 10) / 10;

type DotGroup = {
  tier: 0 | 1;
  fresh: boolean;
  kind: string;
  agent: boolean;
  /** World radius of every node in the group. */
  r: number;
  /** Node indexes. */
  idx: number[];
  dots: SkPath;
};

const unitGlyphs = new Map<string, SkPath>();

/** True for an edge that touches You or the Assistant (hub lines, drawn only on focus). */
export function isHubEdge(scene: MapScene, s: number, t: number): boolean {
  const { nodes } = scene.graph;
  return nodes[s].is_self || nodes[s].is_agent || nodes[t].is_self || nodes[t].is_agent;
}

/** A kind glyph as a path on its 24 x 24 grid (parsed once per kind for the app's lifetime). */
export function unitGlyph(type: string, isAgent: boolean): SkPath | null {
  const d = glyphFor(type, isAgent);
  let p = unitGlyphs.get(d);
  if (!p) {
    const made = Skia.Path.MakeFromSVGString(d);
    if (!made) return null;
    p = Skia.PathBuilder.MakeFromPath(made).setFillType(FillType.EvenOdd).build();
    unitGlyphs.set(d, p);
  }
  return p;
}

export class SceneGeometry {
  readonly scene: MapScene;
  /** [tier][fresh ? 1 : 0] */
  readonly lines: SkPath[][];
  readonly groups: DotGroup[];
  readonly selfIndex: number;
  /** Per group: the glyph path at the last world size asked for. */
  private glyphCache = new Map<DotGroup, { R: number; path: SkPath | null }>();

  constructor(scene: MapScene) {
    this.scene = scene;
    const { nodes, edges, selfIndex } = scene.graph;
    const { x, y, fresh } = scene;
    this.selfIndex = selfIndex;

    const lineStr: string[][][] = [
      [[], []],
      [[], []],
    ];
    for (const e of edges) {
      if (isHubEdge(scene, e.s, e.t)) continue;
      const f = fresh.has(e.s) || fresh.has(e.t) ? 1 : 0;
      lineStr[e.tier][f].push(`M${n1(x[e.s])} ${n1(y[e.s])}L${n1(x[e.t])} ${n1(y[e.t])}`);
    }
    this.lines = lineStr.map((byFresh) => byFresh.map((parts) => pathOf(parts)));

    const byKey = new Map<string, { g: Omit<DotGroup, 'dots'>; parts: string[] }>();
    for (let i = 0; i < nodes.length; i++) {
      if (i === selfIndex) continue;
      const n = nodes[i];
      const f = fresh.has(i);
      const key = `${n.tier}|${f ? 1 : 0}|${n.kind}|${n.is_agent ? 1 : 0}|${n.r}`;
      let entry = byKey.get(key);
      if (!entry) {
        entry = { g: { tier: n.tier, fresh: f, kind: n.kind, agent: n.is_agent, r: n.r, idx: [] }, parts: [] };
        byKey.set(key, entry);
      }
      entry.g.idx.push(i);
      const px = n1(x[i]);
      const py = n1(y[i]);
      entry.parts.push(`M${px} ${py}L${px} ${py}`);
    }
    this.groups = [...byKey.values()]
      .map(({ g, parts }) => ({ ...g, dots: pathOf(parts) }))
      // Draw order: small radii first (big hubs on top); the assistant above other small things.
      .sort((a, b) => Number(a.agent) - Number(b.agent) || a.r - b.r);
  }

  /**
   * All glyphs of a bubble group at world radius R, placed. Built on first use per size; the
   * previous size's path is freed (pictures already recorded keep their own copy).
   */
  glyphs(g: DotGroup, R: number): SkPath | null {
    const key = Math.round(R * 100) / 100;
    const hit = this.glyphCache.get(g);
    if (hit && hit.R === key) return hit.path;
    hit?.path?.dispose();
    const node = this.scene.graph.nodes[g.idx[0]];
    const unit = unitGlyph(node.type, node.is_agent);
    let out: SkPath | null = null;
    if (unit) {
      const b = Skia.PathBuilder.Make().setFillType(FillType.EvenOdd);
      const s = (GLYPH_SCALE * key) / 24;
      const { x, y } = this.scene;
      for (const i of g.idx) {
        b.addPath(unit, Skia.Matrix([s, 0, x[i] - 12 * s, 0, s, y[i] - 12 * s, 0, 0, 1]));
      }
      out = b.build();
    }
    this.glyphCache.set(g, { R: key, path: out });
    return out;
  }

  /** Free the native paths (call once nothing draws this scene's pictures any more). */
  dispose() {
    for (const byFresh of this.lines) for (const p of byFresh) p.dispose();
    for (const g of this.groups) g.dots.dispose();
    for (const { path } of this.glyphCache.values()) path?.dispose();
    this.glyphCache.clear();
  }
}

function pathOf(parts: string[]): SkPath {
  if (!parts.length) return Skia.Path.Make();
  return Skia.Path.MakeFromSVGString(parts.join('')) ?? Skia.Path.Make();
}

// ---------------------------------------------------------------------------------------------
// Paint helpers
// ---------------------------------------------------------------------------------------------

export type MapColors = {
  bg: SkColor;
  text: SkColor;
  accent: SkColor;
  line: SkColor;
  dark: boolean;
  dim: number;
  /** Kind colour (lines and rings). */
  kind: (kind: string) => SkColor;
  /** Fill of a main bubble: the kind colour, in light mode mixed 20% toward the background. */
  mainFill: (kind: string) => SkColor;
};

/** Mix two #rrggbb colours (t = 0: a, 1: b). Anything else returns a unchanged. */
function mixHex(a: string, b: string, t: number): string {
  const re = /^#([0-9a-f]{6})$/i;
  const A = re.exec(a);
  const B = re.exec(b);
  if (!A || !B) return a;
  const ch = (h: string, i: number) => parseInt(h.slice(i, i + 2), 16);
  let out = '#';
  for (const i of [0, 2, 4]) {
    const v = Math.round(ch(A[1], i) * (1 - t) + ch(B[1], i) * t);
    out += v.toString(16).padStart(2, '0');
  }
  return out;
}

export function mapColors(t: Theme): MapColors {
  const dark = t.scheme === 'dark';
  const kinds = new Map<string, SkColor>();
  const mains = new Map<string, SkColor>();
  return {
    bg: Skia.Color(t.colors.bg),
    text: Skia.Color(t.colors.text),
    accent: Skia.Color(t.colors.accent),
    line: Skia.Color(t.colors.textFaint),
    dark,
    dim: dark ? DIM_DARK : DIM_LIGHT,
    kind: (kind: string) => {
      let c = kinds.get(kind);
      if (!c) {
        c = Skia.Color(t.kind(kind).color);
        kinds.set(kind, c);
      }
      return c;
    },
    mainFill: (kind: string) => {
      let c = mains.get(kind);
      if (!c) {
        const k = t.kind(kind).color;
        c = Skia.Color(dark ? k : mixHex(k, t.colors.bg, MAIN_MIX_LIGHT));
        mains.set(kind, c);
      }
      return c;
    },
  };
}

function fill(color: SkColor, alpha = 1): SkPaint {
  const p = Skia.Paint();
  p.setAntiAlias(true);
  p.setColor(color);
  if (alpha < 1) p.setAlphaf(alpha);
  return p;
}

function stroke(color: SkColor, width: number, alpha = 1, round = false): SkPaint {
  const p = fill(color, alpha);
  p.setStyle(PaintStyle.Stroke);
  p.setStrokeWidth(width);
  if (round) {
    p.setStrokeCap(StrokeCap.Round);
    p.setStrokeJoin(StrokeJoin.Round);
  }
  return p;
}


// ---------------------------------------------------------------------------------------------
// Base layers
// ---------------------------------------------------------------------------------------------

export type BaseLayers = {
  /** Small things are recorded (the bucket can show them). */
  hasSmall: boolean;
  /** Lines between main pages. */
  lines0: SkPicture;
  /** Small things' lines and bubbles (drawn under the small-things fade). */
  small: SkPicture;
  /** Main bubbles and You. */
  nodes0: SkPicture;
  /** New pages since the last scene (fade in): tier 1 part and tier 0 part. */
  fresh1: SkPicture;
  fresh0: SkPicture;
};

export function recordBase(geo: SceneGeometry, bucket: number, c: MapColors, lod: Lod): BaseLayers {
  const k = bucketMid(bucket);
  const showSmall = bucketShowsSmall(bucket, lod);
  const linePaint = stroke(c.line, LINE_W / k, lineAlpha(k, c.dark));
  const glyphPaint = fill(c.bg);

  const drawGroups = (canvas: Parameters<Parameters<typeof createPicture>[0]>[0], tier: 0 | 1, fresh: boolean) => {
    for (const g of geo.groups) {
      if (g.tier !== tier || g.fresh !== fresh) continue;
      const size = { tier, is_self: false, r: g.r };
      const R = nodeWorldR(size, k);
      const outline = (tier === 0 ? OUTLINE_MAIN : OUTLINE_SMALL) / k;
      canvas.drawPath(g.dots, stroke(c.bg, 2 * (R + outline), 1, true));
      canvas.drawPath(g.dots, stroke(tier === 0 ? c.mainFill(g.kind) : c.kind(g.kind), 2 * R, tier === 0 ? 1 : SMALL_ALPHA, true));
      if (R * k >= glyphMinR(size)) {
        const gp = geo.glyphs(g, R);
        if (gp) canvas.drawPath(gp, glyphPaint);
      }
    }
  };

  const lines0 = createPicture((canvas) => {
    canvas.drawPath(geo.lines[0][0], linePaint);
  }, WORLD);
  const small = createPicture((canvas) => {
    if (!showSmall) return;
    canvas.drawPath(geo.lines[1][0], linePaint);
    drawGroups(canvas, 1, false);
  }, WORLD);
  const nodes0 = createPicture((canvas) => {
    drawGroups(canvas, 0, false);
    if (geo.selfIndex >= 0) drawSelf(canvas, geo.scene, geo.selfIndex, k, c);
  }, WORLD);
  const fresh1 = createPicture((canvas) => {
    if (!showSmall) return;
    canvas.drawPath(geo.lines[1][1], linePaint);
    drawGroups(canvas, 1, true);
  }, WORLD);
  const fresh0 = createPicture((canvas) => {
    canvas.drawPath(geo.lines[0][1], linePaint);
    drawGroups(canvas, 0, true);
  }, WORLD);
  return { hasSmall: showSmall, lines0, small, nodes0, fresh1, fresh0 };
}


type Canvas = Parameters<Parameters<typeof createPicture>[0]>[0];

function drawGlyph(canvas: Canvas, n: MapNode, cx: number, cy: number, R: number, paint: SkPaint) {
  const unit = unitGlyph(n.type, n.is_agent);
  if (!unit) return;
  const s = (GLYPH_SCALE * R) / 24;
  canvas.save();
  canvas.translate(cx - 12 * s, cy - 12 * s);
  canvas.scale(s, s);
  canvas.drawPath(unit, paint);
  canvas.restore();
}

/** You: a bubble in the text colour, a bg gap, then an accent ring; person glyph in bg. */
function drawSelf(canvas: Canvas, scene: MapScene, i: number, k: number, c: MapColors) {
  const n = scene.graph.nodes[i];
  const x = scene.x[i];
  const y = scene.y[i];
  const R = nodeWorldR(n, k);
  const u = 1 / k;
  canvas.drawCircle(x, y, R + 4 * u + OUTLINE_MAIN * u, fill(c.bg));
  canvas.drawCircle(x, y, R + 3 * u, stroke(c.accent, 2 * u));
  canvas.drawCircle(x, y, R, fill(c.text));
  if (R * k >= glyphMinR(n)) drawGlyph(canvas, { ...n, type: 'person', is_agent: false }, x, y, R, fill(c.bg));
}

/** One bubble at full strength (focus layer). */
function drawNode(canvas: Canvas, scene: MapScene, i: number, k: number, c: MapColors) {
  const n = scene.graph.nodes[i];
  if (n.is_self) {
    drawSelf(canvas, scene, i, k, c);
    return;
  }
  const x = scene.x[i];
  const y = scene.y[i];
  const R = nodeWorldR(n, k);
  const outline = (n.tier === 0 ? OUTLINE_MAIN : OUTLINE_SMALL) / k;
  canvas.drawCircle(x, y, R + outline, fill(c.bg));
  canvas.drawCircle(x, y, R, n.tier === 0 ? fill(c.mainFill(n.kind)) : fill(c.kind(n.kind), SMALL_ALPHA));
  if (R * k >= glyphMinR(n)) drawGlyph(canvas, n, x, y, R, fill(c.bg));
}

// ---------------------------------------------------------------------------------------------
// Focus layer
// ---------------------------------------------------------------------------------------------

/** Neighbours of node i (node indexes, unique). */
export function neighboursOf(scene: MapScene, i: number): number[] {
  const { adj, edges } = scene.graph;
  const out = new Set<number>();
  for (const e of adj[i] ?? []) {
    const edge = edges[e];
    const o = edge.s === i ? edge.t : edge.s;
    if (o !== i) out.add(o);
  }
  return [...out];
}

/**
 * The focused page, its neighbours (even hidden small things) and the lines between them, at
 * full strength, plus a ring around the focused bubble. A page with many lines (You) gets fainter
 * lines, so they do not turn into a solid burst.
 */
export function recordFocus(scene: MapScene, focus: number, neighbours: number[], bucket: number, c: MapColors): SkPicture {
  const k = bucketMid(bucket);
  return createPicture((canvas) => {
    const n = scene.graph.nodes[focus];
    const color = n.is_self ? c.accent : c.kind(n.kind);
    const fx = scene.x[focus];
    const fy = scene.y[focus];
    const parts: string[] = [];
    for (const o of neighbours) parts.push(`M${n1(fx)} ${n1(fy)}L${n1(scene.x[o])} ${n1(scene.y[o])}`);
    if (parts.length) {
      const path = pathOf(parts);
      canvas.drawPath(path, stroke(color, FOCUS_LINE_W / k, focusLineAlpha(neighbours.length), true));
      path.dispose();
    }
    // Small things first, main pages above, You on top of the neighbours.
    const order = [...neighbours].sort((a, b) => {
      const A = scene.graph.nodes[a];
      const B = scene.graph.nodes[b];
      return Number(A.is_self) - Number(B.is_self) || B.tier - A.tier || A.r - B.r;
    });
    for (const o of order) drawNode(canvas, scene, o, k, c);
    drawNode(canvas, scene, focus, k, c);
    const R = nodeWorldR(n, k) + (n.is_self ? 5 / k : 0);
    canvas.drawCircle(fx, fy, R + (FOCUS_RING_GAP + FOCUS_RING_W / 2) / k, stroke(c.text, FOCUS_RING_W / k));
  }, WORLD);
}
