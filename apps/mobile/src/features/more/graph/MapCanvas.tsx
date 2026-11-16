import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Svg, { G, Path, Rect, Text as SvgText } from 'react-native-svg';
import { IconButton } from '@/src/components/ui';
import { useTheme, type Theme } from '@/src/theme';
import { adjacency, focusOf, fullName, mapLabel, type Focus } from './focus';
import { circlePath, glyphFor, placeGlyph } from './glyphs';
import { boundsOf, type MapData, type Positions } from './layout';

type View3 = { x: number; y: number; k: number };

const MIN_K = 0.1;
const MAX_K = 6;
/** Labels: the owner and the assistant from 0.45, main objects from 0.6, the rest from 1.3. */
const KEY_LABEL_K = 0.45;
const MAIN_LABEL_K = 0.6;
const ALL_LABEL_K = 1.3;
/** A glyph is drawn when its bubble is at least this big on screen (radius, pt). */
const GLYPH_MIN_R = 6.5;
/** Half of a 44 pt touch target. */
const HIT_PX = 22;
/** Relation words on the focused lines, when there are not too many of them. */
const MAX_RELATION_LABELS = 24;
/** SVG text does not inherit the app font on web. */
const LABEL_FONT = Platform.OS === 'web' ? '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif' : undefined;
const CENTRE_MS = 360;

const clampK = (k: number) => Math.min(MAX_K, Math.max(MIN_K, k));
/** Zoom in steps of about 19%, so labels re-render a few times per pinch, not every frame. */
const bucketK = (k: number) => Math.pow(2, Math.round(Math.log2(k) * 4) / 4);

/** Fit the drawn nodes into the canvas. */
function fitView(data: MapData, pos: Positions, w: number, h: number): View3 {
  const b = boundsOf(data, pos);
  const pad = 40;
  const bw = Math.max(1, b.maxX - b.minX);
  const bh = Math.max(1, b.maxY - b.minY);
  const k = clampK(Math.min((w - pad * 2) / bw, (h - pad * 2) / bh, 2.2));
  return { k, x: w / 2 - ((b.minX + b.maxX) / 2) * k, y: h / 2 - ((b.minY + b.maxY) / 2) * k };
}

/** A gentle bend, always to the same side of a line, so crossing lines read apart. */
function curve(x1: number, y1: number, x2: number, y2: number) {
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  const bend = 0.12;
  const cx = mx - (y2 - y1) * bend;
  const cy = my + (x2 - x1) * bend;
  return {
    d: `M${x1.toFixed(1)} ${y1.toFixed(1)}Q${cx.toFixed(1)} ${cy.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`,
    // The point of the curve halfway along (t = 0.5).
    mid: { x: 0.25 * x1 + 0.5 * cx + 0.25 * x2, y: 0.25 * y1 + 0.5 * cy + 0.25 * y2 },
  };
}

export type MapCanvasProps = {
  data: MapData;
  positions: Positions;
  /** Space kept clear at the bottom (footer pill or the peek card). */
  bottomInset?: number;
  /** The focused bubble, if any. */
  focusId: string | null;
  /** A bubble was tapped (its id), or empty space (null). */
  onTap: (id: string | null) => void;
  /** Jump instead of glide (Reduce Motion). */
  reduceMotion?: boolean;
};

/**
 * The map drawing: pan, pinch (and wheel on web), double-tap to fit, tap a bubble to focus it.
 * The transform lives on one group; lines and bubbles are memoised paths that never re-render
 * while moving, and labels and glyphs re-render only when the zoom step or the visible area
 * changes. Focus dims the whole base drawing with one opacity and redraws only the focused
 * neighbourhood on top.
 */
export function MapCanvas({ data, positions, bottomInset = 0, focusId, onTap, reduceMotion = false }: MapCanvasProps) {
  const t = useTheme();
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [view, setView] = useState<View3>({ x: 0, y: 0, k: 1 });
  // Holds the live transform between frames; React state follows once per animation frame.
  const [ctl] = useState(() => new ViewController(setView));
  const [fittedFor, setFittedFor] = useState<Positions | null>(null);
  const containerRef = useRef<View>(null);
  useEffect(() => () => ctl.dispose(), [ctl]);

  const adj = useMemo(() => adjacency(data), [data]);
  const focus = useMemo(() => focusOf(data, adj, focusId), [data, adj, focusId]);

  const fit = useCallback(() => {
    if (!size.w || !size.h) return;
    ctl.animateTo(fitView(data, positions, size.w, size.h - bottomInset), reduceMotion ? 0 : CENTRE_MS);
  }, [ctl, data, positions, size.w, size.h, bottomInset, reduceMotion]);

  // Fit once per new layout (a refetch with the same layout keeps where the owner was).
  if (size.w && size.h && fittedFor !== positions) {
    setFittedFor(positions);
    ctl.set(fitView(data, positions, size.w, size.h - bottomInset), true);
  }

  // Glide so the focused bubble and its neighbours sit in the clear area above the peek card.
  const centredFor = useRef<string | null>(null);
  useEffect(() => {
    const id = focus ? data.nodes[focus.index].id : null;
    if (id === centredFor.current) return;
    centredFor.current = id;
    if (!focus || !size.w || !size.h) return;
    const idx = [focus.index, ...focus.neighbours];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const i of idx) {
      const r = data.nodes[i].r + 24;
      minX = Math.min(minX, positions.x[i] - r);
      maxX = Math.max(maxX, positions.x[i] + r);
      minY = Math.min(minY, positions.y[i] - r);
      maxY = Math.max(maxY, positions.y[i] + r);
    }
    const areaH = Math.max(120, size.h - bottomInset);
    const kFit = Math.min((size.w - 48) / (maxX - minX), (areaH - 48) / (maxY - minY));
    const v = ctl.get();
    const k = clampK(Math.min(Math.max(v.k, 1), kFit, 2.4));
    const gx = (minX + maxX) / 2;
    const gy = (minY + maxY) / 2;
    ctl.animateTo({ k, x: size.w / 2 - gx * k, y: areaH / 2 - gy * k }, reduceMotion ? 0 : CENTRE_MS);
  }, [focus, data, positions, size.w, size.h, bottomInset, ctl, reduceMotion]);

  const handleTap = useCallback(
    (sx: number, sy: number) => {
      const v = ctl.get();
      const gx = (sx - v.x) / v.k;
      const gy = (sy - v.y) / v.k;
      let best = -1;
      let bestD = Infinity;
      for (let i = 0; i < data.nodes.length; i++) {
        const d = Math.hypot(positions.x[i] - gx, positions.y[i] - gy);
        const reach = Math.max(HIT_PX / v.k, data.nodes[i].r + 6 / v.k);
        if (d <= reach && d - data.nodes[i].r < bestD) {
          bestD = d - data.nodes[i].r;
          best = i;
        }
      }
      onTap(best >= 0 ? data.nodes[best].id : null);
    },
    [ctl, data, positions, onTap],
  );

  // Gestures run on the JS thread; the drawing is memoised so a move only changes one prop.
  const gesture = useMemo(() => makeGesture(ctl, fit, handleTap), [ctl, fit, handleTap]);

  // ---- web: wheel / trackpad zoom around the pointer
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const el = containerRef.current as unknown as HTMLElement | null;
    if (!el || typeof el.addEventListener !== 'function') return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const speed = e.ctrlKey ? 0.01 : 0.0025;
      ctl.zoomAt(Math.exp(-e.deltaY * speed), e.clientX - rect.left, e.clientY - rect.top);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [ctl]);

  const onLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    if (width !== size.w || height !== size.h) setSize({ w: width, h: height });
  };

  // ---- drawing
  const palette = useMemo(() => paletteOf(t), [t]);
  const allIdx = useMemo(() => data.nodes.map((_, i) => i), [data]);

  const edges = useMemo(() => {
    // Lines between main objects (or to the owner) a little stronger than the rest.
    let strong = '';
    let light = '';
    for (const e of data.edges) {
      const a = data.nodes[e.s];
      const b = data.nodes[e.t];
      const { d } = curve(positions.x[e.s], positions.y[e.s], positions.x[e.t], positions.y[e.t]);
      if ((a.main || a.is_self) && (b.main || b.is_self)) strong += d;
      else light += d;
    }
    return { strong, light };
  }, [data, positions]);

  const bubbles = useMemo(() => bubbleShapes(data, positions, allIdx, palette), [data, positions, allIdx, palette]);

  const kq = bucketK(view.k);
  // The visible area, in steps of half a screen, so a pan re-renders labels only now and then.
  const cellW = Math.max(1, size.w / 2);
  const cellH = Math.max(1, size.h / 2);
  const cx = Math.round(view.x / cellW);
  const cy = Math.round(view.y / cellH);
  const area = useMemo(() => {
    const vx = cx * cellW;
    const vy = cy * cellH;
    // Graph-space rect of the screen plus one cell on each side.
    return {
      minX: (-vx - cellW * 2) / kq,
      maxX: (size.w - vx + cellW * 2) / kq,
      minY: (-vy - cellH * 2) / kq,
      maxY: (size.h - vy + cellH * 2) / kq,
    };
  }, [cx, cy, cellW, cellH, kq, size.w, size.h]);

  const glyphs = useMemo(() => glyphPath(data, positions, allIdx, kq, area), [data, positions, allIdx, kq, area]);

  const focusShapes = useMemo(() => {
    if (!focus) return null;
    const idx = [...focus.neighbours, focus.index];
    const n = data.nodes[focus.index];
    let lines = '';
    for (const ei of focus.edges) {
      const e = data.edges[ei];
      lines += curve(positions.x[e.s], positions.y[e.s], positions.x[e.t], positions.y[e.t]).d;
    }
    const color = n.is_self ? palette.accent : t.kind(n.type).color;
    const fx = positions.x[focus.index];
    const fy = positions.y[focus.index];
    return {
      lines,
      color,
      halo: circlePath(fx, fy, n.r + 7),
      ring: circlePath(fx, fy, n.r + 3.5),
      bubbles: bubbleShapes(data, positions, idx, palette),
      glyphs: glyphPath(data, positions, idx, Math.max(kq, 2), null),
    };
  }, [focus, data, positions, palette, t, kq]);

  const labels = useMemo(
    () => (size.w ? placeLabels(data, positions, focus, kq, area) : null),
    [data, positions, focus, kq, area, size.w],
  );

  const transform = `translate(${view.x.toFixed(2)} ${view.y.toFixed(2)}) scale(${view.k.toFixed(4)})`;
  const focused = focus ? data.nodes[focus.index] : null;

  return (
    <View style={styles.fill}>
      <GestureDetector gesture={gesture}>
        <View
          ref={containerRef}
          style={styles.fill}
          onLayout={onLayout}
          collapsable={false}
          accessible
          accessibilityRole="image"
          accessibilityLabel={
            focused
              ? `Map, showing ${fullName(focused)} and ${focus!.neighbours.length} joined pages. Tap empty space to see the whole map.`
              : `Map of ${data.nodes.length} pages. Tap a bubble to see what it is joined to. Browse lists them all.`
          }
        >
          {size.w > 0 ? (
            <Svg width={size.w} height={size.h}>
              <G transform={transform}>
                <BaseLayer
                  edges={edges}
                  bubbles={bubbles}
                  glyphs={glyphs}
                  palette={palette}
                  dimmed={!!focus}
                />
                {focusShapes ? <FocusLayer shapes={focusShapes} palette={palette} /> : null}
                {labels ? <LabelLayer labels={labels} palette={palette} /> : null}
              </G>
            </Svg>
          ) : null}
        </View>
      </GestureDetector>
      <View style={[styles.controls, { bottom: bottomInset + 12 }]} pointerEvents="box-none">
        <View
          style={[
            styles.controlStack,
            { backgroundColor: t.colors.surface, borderColor: t.colors.border, borderRadius: t.radii.md },
          ]}
        >
          <IconButton icon="add" accessibilityLabel="Zoom in" onPress={() => ctl.zoomAt(1.5, size.w / 2, (size.h - bottomInset) / 2)} />
          <View style={[styles.hair, { backgroundColor: t.colors.border }]} />
          <IconButton icon="remove" accessibilityLabel="Zoom out" onPress={() => ctl.zoomAt(1 / 1.5, size.w / 2, (size.h - bottomInset) / 2)} />
          <View style={[styles.hair, { backgroundColor: t.colors.border }]} />
          <IconButton icon="scan-outline" accessibilityLabel="Fit the whole map" onPress={fit} />
        </View>
      </View>
    </View>
  );
}

// ---------------------------------------------------------------- shapes

type Palette = {
  edge: string;
  bg: string;
  surface: string;
  border: string;
  text: string;
  muted: string;
  accent: string;
  /** Glyph colour on top of a kind colour: white on light, near-black on dark (kind colours are pastel there). */
  glyph: string;
  kind: (type: string) => string;
  agent: string;
};

function paletteOf(t: Theme): Palette {
  return {
    edge: t.colors.textMuted,
    bg: t.colors.bg,
    surface: t.colors.surface,
    border: t.colors.border,
    text: t.colors.text,
    muted: t.colors.textMuted,
    accent: t.colors.accent,
    glyph: t.scheme === 'dark' ? t.colors.bg : '#FFFFFF',
    kind: (type) => t.kind(type).color,
    agent: t.kind('agent').color,
  };
}

type BubbleShapes = {
  /** One path per fill colour. */
  fills: [string, string][];
  /** Rings around the owner (accent) and the assistant. */
  rings: [string, string][];
  /** Small "whose" dots on opinions. */
  badges: [string, string][];
};

function push(map: Map<string, string>, key: string, d: string) {
  map.set(key, (map.get(key) ?? '') + d);
}

function bubbleShapes(data: MapData, p: Positions, idx: number[], pal: Palette): BubbleShapes {
  const fills = new Map<string, string>();
  const rings = new Map<string, string>();
  const badges = new Map<string, string>();
  for (const i of idx) {
    const n = data.nodes[i];
    const x = p.x[i];
    const y = p.y[i];
    const color = n.is_self ? pal.accent : n.is_agent ? pal.agent : pal.kind(n.type);
    push(fills, color, circlePath(x, y, n.r));
    if (n.is_self) push(rings, pal.accent, circlePath(x, y, n.r + 3.5));
    else if (n.is_agent) push(rings, pal.agent, circlePath(x, y, n.r + 3));
    if (n.type === 'opinion' && n.holder) {
      const br = Math.max(3.2, n.r * 0.42);
      const off = n.r * 0.74;
      push(badges, n.holder === 'self' ? pal.accent : pal.agent, circlePath(x + off, y + off, br));
    }
  }
  return { fills: [...fills.entries()], rings: [...rings.entries()], badges: [...badges.entries()] };
}

type Area = { minX: number; maxX: number; minY: number; maxY: number };

/** Glyphs for bubbles big enough on screen (and in view), all in one path. */
function glyphPath(data: MapData, p: Positions, idx: number[], kq: number, area: Area | null): string {
  let d = '';
  for (const i of idx) {
    const n = data.nodes[i];
    if (n.r * kq < GLYPH_MIN_R) continue;
    const x = p.x[i];
    const y = p.y[i];
    if (area && (x < area.minX || x > area.maxX || y < area.minY || y > area.maxY)) continue;
    d += placeGlyph(glyphFor(n.type, n.is_agent), x, y, n.r * 1.18);
  }
  return d;
}

// ---------------------------------------------------------------- labels

type Label = {
  key: string;
  /** Pill rect, graph units. */
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  font: number;
  weight: '400' | '600' | '700';
  tone: 'text' | 'muted' | 'accent';
  /** Relation words sit on lines and are a little quieter. */
  relation?: boolean;
};

type Box = { x0: number; y0: number; x1: number; y1: number };

const hits = (a: Box, b: Box) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

/** Rough text width: SVG text cannot be measured before it is drawn. */
const textWidth = (text: string, font: number, bold: boolean) => text.length * font * (bold ? 0.6 : 0.56);

/**
 * Name pills, placed greedily by importance (the owner, the focused bubble and its neighbours,
 * then main objects by lines, then the rest), each below its bubble or else above it, skipped when
 * neither spot is free. Works in screen points so spacing is the same at every zoom.
 */
function placeLabels(data: MapData, p: Positions, focus: Focus | null, kq: number, area: Area): Label[] {
  const inArea = (i: number) => p.x[i] >= area.minX && p.x[i] <= area.maxX && p.y[i] >= area.minY && p.y[i] <= area.maxY;
  const candidates: { i: number; prio: number }[] = [];
  let obstacles: number[];
  if (focus) {
    candidates.push({ i: focus.index, prio: 1e6 });
    for (const i of focus.neighbours) candidates.push({ i, prio: 1e4 + data.nodes[i].degree + (data.nodes[i].main ? 500 : 0) });
    obstacles = [focus.index, ...focus.neighbours];
  } else {
    obstacles = [];
    data.nodes.forEach((n, i) => {
      if (!inArea(i)) return;
      obstacles.push(i);
      const key = n.is_self || n.is_agent;
      if (key ? kq < KEY_LABEL_K : n.main ? kq < MAIN_LABEL_K : kq < ALL_LABEL_K) return;
      candidates.push({ i, prio: (n.is_self ? 1e5 : n.is_agent ? 5e4 : n.main ? 1000 : 0) + n.degree });
    });
  }
  candidates.sort((a, b) => b.prio - a.prio);

  const placed: Box[] = [];
  const bubbleBox = new Map<number, Box>();
  for (const i of obstacles) {
    // Names may sit over small attached dots when zoomed out, never over main bubbles.
    const n = data.nodes[i];
    if (!focus && !n.main && !n.is_self && !n.is_agent && n.r * kq < 9) continue;
    const r = n.r * kq + 2;
    const x = p.x[i] * kq;
    const y = p.y[i] * kq;
    bubbleBox.set(i, { x0: x - r, y0: y - r, x1: x + r, y1: y + r });
  }
  const free = (b: Box, own: number) => {
    for (const q of placed) if (hits(b, q)) return false;
    for (const [i, q] of bubbleBox) if (i !== own && hits(b, q)) return false;
    return true;
  };

  const out: Label[] = [];
  const add = (key: string, box: Box, text: string, font: number, weight: Label['weight'], tone: Label['tone'], relation?: boolean) => {
    placed.push(box);
    out.push({
      key,
      x: box.x0 / kq,
      y: box.y0 / kq,
      w: (box.x1 - box.x0) / kq,
      h: (box.y1 - box.y0) / kq,
      text,
      font: font / kq,
      weight,
      tone,
      relation,
    });
  };

  for (const { i } of candidates) {
    const n = data.nodes[i];
    const isFocus = focus?.index === i;
    const strong = isFocus || n.is_self || n.main;
    const font = isFocus ? 13 : n.main || n.is_self || n.is_agent ? 12 : 11;
    const weight: Label['weight'] = isFocus ? '700' : strong ? '600' : '400';
    const text = mapLabel(n);
    const w = textWidth(text, font, weight !== '400') + font;
    const h = font * 1.6;
    const x = p.x[i] * kq;
    const y = p.y[i] * kq;
    const r = n.r * kq;
    const below = { x0: x - w / 2, y0: y + r + 3, x1: x + w / 2, y1: y + r + 3 + h };
    const above = { x0: x - w / 2, y0: y - r - 3 - h, x1: x + w / 2, y1: y - r - 3 };
    const right = { x0: x + r + 4, y0: y - h / 2, x1: x + r + 4 + w, y1: y + h / 2 };
    const left = { x0: x - r - 4 - w, y0: y - h / 2, x1: x - r - 4, y1: y + h / 2 };
    const tone: Label['tone'] = n.is_self ? 'accent' : strong || !!focus ? 'text' : 'muted';
    // Below first (calmest), then above, then the sides; the focused name always shows.
    const spot = [below, above, right, left].find((b) => free(b, i)) ?? (isFocus ? below : null);
    if (spot) add(n.id, spot, text, font, weight, tone);
  }

  // Relation words on the focused lines, where there is room.
  if (focus && focus.edges.length <= MAX_RELATION_LABELS) {
    const font = 10.5;
    for (const ei of focus.edges) {
      const e = data.edges[ei];
      if (!e.relation) continue;
      const { mid } = curve(p.x[e.s], p.y[e.s], p.x[e.t], p.y[e.t]);
      const w = textWidth(e.relation, font, false) + font * 0.9;
      const h = font * 1.5;
      const x = mid.x * kq;
      const y = mid.y * kq;
      const box = { x0: x - w / 2, y0: y - h / 2, x1: x + w / 2, y1: y + h / 2 };
      if (free(box, -1)) add(`rel:${e.id}`, box, e.relation, font, '400', 'muted', true);
    }
  }
  return out;
}

// ---------------------------------------------------------------- gestures

/**
 * The live map transform. Gestures change it many times a frame; React hears about it at most
 * once per animation frame (or at once for a jump like "fit"). `animateTo` glides; any touch
 * stops the glide.
 */
class ViewController {
  private view: View3 = { x: 0, y: 0, k: 1 };
  private frame: number | null = null;
  private anim: number | null = null;
  private pinching = false;
  private pinchFrom = { view: this.view, gx: 0, gy: 0 };

  constructor(private readonly onChange: (v: View3) => void) {}

  get(): View3 {
    return this.view;
  }

  set(next: View3, immediate = false): void {
    this.view = next;
    if (immediate) {
      this.cancelFrame();
      this.onChange(next);
      return;
    }
    if (this.frame != null) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      this.onChange(this.view);
    });
  }

  /** Glide to a view (ease-out); ms 0 jumps. Zoom moves in log space so it feels even. */
  animateTo(target: View3, ms: number): void {
    this.stop();
    if (ms <= 0) {
      this.set(target, true);
      return;
    }
    const from = this.view;
    const start = Date.now();
    const step = () => {
      const u = Math.min(1, (Date.now() - start) / ms);
      const e = 1 - Math.pow(1 - u, 3);
      const k = Math.exp(Math.log(from.k) + (Math.log(target.k) - Math.log(from.k)) * e);
      const next = { k, x: from.x + (target.x - from.x) * e, y: from.y + (target.y - from.y) * e };
      this.view = next;
      this.onChange(next);
      this.anim = u < 1 ? requestAnimationFrame(step) : null;
    };
    this.anim = requestAnimationFrame(step);
  }

  pan(dx: number, dy: number): void {
    if (this.pinching) return;
    this.stop();
    this.set({ ...this.view, x: this.view.x + dx, y: this.view.y + dy });
  }

  pinchStart(fx: number, fy: number): void {
    this.stop();
    this.pinching = true;
    const v = this.view;
    this.pinchFrom = { view: v, gx: (fx - v.x) / v.k, gy: (fy - v.y) / v.k };
  }

  /** Keeps the point under the fingers under the fingers (this also pans with two fingers). */
  pinch(scale: number, fx: number, fy: number): void {
    const { view: v0, gx, gy } = this.pinchFrom;
    const k = clampK(v0.k * scale);
    this.set({ k, x: fx - gx * k, y: fy - gy * k });
  }

  pinchEnd(): void {
    this.pinching = false;
  }

  zoomAt(factor: number, sx: number, sy: number): void {
    this.stop();
    const v = this.view;
    const k = clampK(v.k * factor);
    const gx = (sx - v.x) / v.k;
    const gy = (sy - v.y) / v.k;
    this.set({ k, x: sx - gx * k, y: sy - gy * k });
  }

  dispose(): void {
    this.stop();
    this.cancelFrame();
  }

  private stop(): void {
    if (this.anim != null) cancelAnimationFrame(this.anim);
    this.anim = null;
  }

  private cancelFrame(): void {
    if (this.frame != null) cancelAnimationFrame(this.frame);
    this.frame = null;
  }
}

/** Pan + pinch together; a tap focuses a bubble (or clears on empty space); a double tap fits. */
function makeGesture(ctl: ViewController, onDoubleTap: () => void, onTap: (x: number, y: number) => void) {
  const pan = Gesture.Pan()
    .runOnJS(true)
    .minDistance(4)
    .averageTouches(true)
    .onChange((e) => ctl.pan(e.changeX, e.changeY));
  const pinch = Gesture.Pinch()
    .runOnJS(true)
    .onStart((e) => ctl.pinchStart(e.focalX, e.focalY))
    .onUpdate((e) => ctl.pinch(e.scale, e.focalX, e.focalY))
    .onFinalize(() => ctl.pinchEnd());
  const doubleTap = Gesture.Tap()
    .runOnJS(true)
    .numberOfTaps(2)
    .maxDelay(250)
    .onEnd((_e, ok) => {
      if (ok) onDoubleTap();
    });
  const singleTap = Gesture.Tap()
    .runOnJS(true)
    .maxDuration(300)
    .maxDistance(10)
    .onEnd((e, ok) => {
      if (ok) onTap(e.x, e.y);
    });
  return Gesture.Race(Gesture.Simultaneous(pan, pinch), Gesture.Exclusive(doubleTap, singleTap));
}

// ---------------------------------------------------------------- layers

const Bubbles = memo(function Bubbles({ shapes, glyphs, palette }: { shapes: BubbleShapes; glyphs: string; palette: Palette }) {
  return (
    <G>
      {shapes.rings.map(([color, d]) => (
        <Path key={`r${color}`} d={d} fill={palette.bg} stroke={color} strokeWidth={1.75} vectorEffect="non-scaling-stroke" />
      ))}
      {shapes.fills.map(([color, d]) => (
        // A thin halo in the background colour lifts each bubble off the lines under it.
        <Path key={`f${color}`} d={d} fill={color} stroke={palette.bg} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
      ))}
      {glyphs ? <Path d={glyphs} fill={palette.glyph} fillRule="evenodd" /> : null}
      {shapes.badges.map(([color, d]) => (
        <Path key={`b${color}`} d={d} fill={color} stroke={palette.bg} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
      ))}
    </G>
  );
});

const BaseLayer = memo(function BaseLayer({
  edges,
  bubbles,
  glyphs,
  palette,
  dimmed,
}: {
  edges: { strong: string; light: string };
  bubbles: BubbleShapes;
  glyphs: string;
  palette: Palette;
  dimmed: boolean;
}) {
  return (
    <G opacity={dimmed ? 0.18 : 1}>
      {edges.light ? (
        <Path d={edges.light} stroke={palette.edge} strokeOpacity={0.3} strokeWidth={1} vectorEffect="non-scaling-stroke" fill="none" />
      ) : null}
      {edges.strong ? (
        <Path d={edges.strong} stroke={palette.edge} strokeOpacity={0.42} strokeWidth={1.4} vectorEffect="non-scaling-stroke" fill="none" />
      ) : null}
      <Bubbles shapes={bubbles} glyphs={glyphs} palette={palette} />
    </G>
  );
});

const FocusLayer = memo(function FocusLayer({
  shapes,
  palette,
}: {
  shapes: { lines: string; color: string; halo: string; ring: string; bubbles: BubbleShapes; glyphs: string };
  palette: Palette;
}) {
  return (
    <G>
      {shapes.lines ? (
        <Path d={shapes.lines} stroke={shapes.color} strokeOpacity={0.75} strokeWidth={2} vectorEffect="non-scaling-stroke" fill="none" />
      ) : null}
      <Path d={shapes.halo} fill={shapes.color} fillOpacity={0.16} />
      <Path d={shapes.ring} fill={palette.bg} stroke={shapes.color} strokeWidth={2} vectorEffect="non-scaling-stroke" />
      <Bubbles shapes={shapes.bubbles} glyphs={shapes.glyphs} palette={palette} />
    </G>
  );
});

const LabelLayer = memo(function LabelLayer({ labels, palette }: { labels: Label[]; palette: Palette }) {
  const tone = { text: palette.text, muted: palette.muted, accent: palette.accent };
  return (
    <G>
      {labels.map((l) => (
        <G key={l.key}>
          <Rect
            x={l.x}
            y={l.y}
            width={l.w}
            height={l.h}
            rx={l.h / 2}
            ry={l.h / 2}
            fill={l.relation ? palette.bg : palette.surface}
            fillOpacity={l.relation ? 0.9 : 0.94}
            stroke={l.relation ? undefined : palette.border}
            strokeWidth={0.75}
            vectorEffect="non-scaling-stroke"
          />
          <SvgText
            x={l.x + l.w / 2}
            y={l.y + l.h / 2 + l.font * 0.35}
            fontSize={l.font}
            fontFamily={LABEL_FONT}
            fontWeight={l.weight}
            fill={tone[l.tone]}
            textAnchor="middle"
          >
            {l.text}
          </SvgText>
        </G>
      ))}
    </G>
  );
});

const styles = StyleSheet.create({
  fill: { flex: 1, overflow: 'hidden' },
  controls: { position: 'absolute', right: 12 },
  controlStack: { borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  hair: { height: StyleSheet.hairlineWidth, marginHorizontal: 8 },
});
