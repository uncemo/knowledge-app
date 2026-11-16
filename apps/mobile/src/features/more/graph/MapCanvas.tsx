import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Svg, { Circle, G, Path, Text as SvgText } from 'react-native-svg';
import { IconButton } from '@/src/components/ui';
import { displayName } from '@/src/lib';
import { useTheme } from '@/src/theme';
import { boundsOf, type MapData, type Positions } from './layout';

type View3 = { x: number; y: number; k: number };

const MIN_K = 0.1;
const MAX_K = 6;
/** DESIGN.md 4.9: main labels from 0.7, attached from 1.6. */
const MAIN_LABEL_K = 0.7;
const ALL_LABEL_K = 1.6;
const LABEL_CHARS = 20;
const LABEL_PX = 12;
/** Half of a 44 pt touch target. */
const HIT_PX = 22;
/** SVG text does not inherit the app font on web. */
const LABEL_FONT = Platform.OS === 'web' ? '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif' : undefined;

const clampK = (k: number) => Math.min(MAX_K, Math.max(MIN_K, k));
/** Zoom in steps of about 19%, so labels re-render a few times per pinch, not every frame. */
const bucketK = (k: number) => Math.pow(2, Math.round(Math.log2(k) * 4) / 4);

function truncate(name: string): string {
  return name.length > LABEL_CHARS ? `${name.slice(0, LABEL_CHARS - 1).trimEnd()}…` : name;
}

/** Fit the drawn nodes into the canvas. */
function fitView(data: MapData, pos: Positions, w: number, h: number): View3 {
  const b = boundsOf(data, pos);
  const pad = 32;
  const bw = Math.max(1, b.maxX - b.minX);
  const bh = Math.max(1, b.maxY - b.minY);
  const k = clampK(Math.min((w - pad * 2) / bw, (h - pad * 2) / bh, 2.2));
  return { k, x: w / 2 - ((b.minX + b.maxX) / 2) * k, y: h / 2 - ((b.minY + b.maxY) / 2) * k };
}

export type MapCanvasProps = {
  data: MapData;
  positions: Positions;
  /** Space kept clear at the bottom (footer pill). */
  bottomInset?: number;
  /** A bubble was tapped. */
  onSelect: (id: string) => void;
};

/**
 * The map drawing: pan, pinch (and wheel on web), double-tap to fit, tap a dot to see it in a card.
 * The transform lives on one group; edges and dots are memoised paths that never re-render while
 * moving, and labels re-render only when the zoom step or the visible area changes.
 */
export function MapCanvas({ data, positions, bottomInset = 0, onSelect }: MapCanvasProps) {
  const t = useTheme();
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [view, setView] = useState<View3>({ x: 0, y: 0, k: 1 });
  // Holds the live transform between frames; React state follows once per animation frame.
  const [ctl] = useState(() => new ViewController(setView));
  const [fittedFor, setFittedFor] = useState<Positions | null>(null);
  const containerRef = useRef<View>(null);
  useEffect(() => () => ctl.dispose(), [ctl]);

  const fit = useCallback(() => {
    if (!size.w || !size.h) return;
    ctl.set(fitView(data, positions, size.w, size.h - bottomInset), true);
  }, [ctl, data, positions, size.w, size.h, bottomInset]);

  // Fit once per new layout (a refetch with the same layout keeps where the owner was).
  if (size.w && size.h && fittedFor !== positions) {
    setFittedFor(positions);
    const v = fitView(data, positions, size.w, size.h - bottomInset);
    ctl.set(v, true);
  }

  const onTap = useCallback(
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
      if (best >= 0) onSelect(data.nodes[best].id);
    },
    [ctl, data, positions, onSelect],
  );

  // Gestures run on the JS thread; the drawing is memoised so a move only changes one prop.
  const gesture = useMemo(() => makeGesture(ctl, fit, onTap), [ctl, fit, onTap]);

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
  const edgeColor = t.colors.textFaint;
  const edgePath = useMemo(() => {
    let d = '';
    for (const e of data.edges) {
      d += `M${positions.x[e.s].toFixed(1)} ${positions.y[e.s].toFixed(1)}L${positions.x[e.t].toFixed(1)} ${positions.y[e.t].toFixed(1)}`;
    }
    return d;
  }, [data, positions]);

  const dotPaths = useMemo(() => {
    // One path per kind colour: a few elements instead of hundreds.
    const byColor = new Map<string, string>();
    data.nodes.forEach((n, i) => {
      const color = t.kind(n.type).color;
      const cx = positions.x[i];
      const cy = positions.y[i];
      const r = n.r;
      const d = `M${(cx - r).toFixed(1)} ${cy.toFixed(1)}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;
      byColor.set(color, (byColor.get(color) ?? '') + d);
    });
    return [...byColor.entries()];
  }, [data, positions, t]);

  const selfRings = useMemo(
    () =>
      data.nodes
        .map((n, i) => (n.is_self ? { cx: positions.x[i], cy: positions.y[i], r: n.r + 3 } : null))
        .filter((v): v is { cx: number; cy: number; r: number } => v !== null),
    [data, positions],
  );

  const kq = bucketK(view.k);
  // The visible area, in steps of half a screen, so a pan re-renders labels only now and then.
  const cellW = Math.max(1, size.w / 2);
  const cellH = Math.max(1, size.h / 2);
  const cx = Math.round(view.x / cellW);
  const cy = Math.round(view.y / cellH);
  const labelsShown = kq >= MAIN_LABEL_K;

  const labels = useMemo(() => {
    if (!labelsShown || !size.w) return null;
    const vx = cx * cellW;
    const vy = cy * cellH;
    // Graph-space rect of the screen plus one cell on each side.
    const minX = (-vx - cellW * 2) / kq;
    const maxX = (size.w - vx + cellW * 2) / kq;
    const minY = (-vy - cellH * 2) / kq;
    const maxY = (size.h - vy + cellH * 2) / kq;
    const font = LABEL_PX / kq;
    const out: { key: string; x: number; y: number; text: string; main: boolean }[] = [];
    data.nodes.forEach((n, i) => {
      if (!n.main && kq < ALL_LABEL_K) return;
      const x = positions.x[i];
      const y = positions.y[i];
      if (x < minX || x > maxX || y < minY || y > maxY) return;
      out.push({ key: n.id, x, y: y + n.r + font * 1.05, text: truncate(displayName(n)), main: n.main });
    });
    return { font, items: out };
  }, [labelsShown, size.w, size.h, cx, cy, cellW, cellH, kq, data, positions]);

  const transform = `translate(${view.x.toFixed(2)} ${view.y.toFixed(2)}) scale(${view.k.toFixed(4)})`;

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
          accessibilityLabel={`Map of ${data.nodes.length} pages. Tap a dot to see everything about it. Browse lists them all.`}
        >
          {size.w > 0 ? (
            <Svg width={size.w} height={size.h}>
              <G transform={transform}>
                <EdgeLayer d={edgePath} color={edgeColor} />
                <DotLayer paths={dotPaths} rings={selfRings} ringColor={t.colors.accent} />
                {labels ? (
                  <LabelLayer
                    items={labels.items}
                    font={labels.font}
                    color={t.colors.text}
                    muted={t.colors.textMuted}
                  />
                ) : null}
              </G>
            </Svg>
          ) : null}
        </View>
      </GestureDetector>
      <View style={[styles.controls, { bottom: bottomInset + 12 }]} pointerEvents="box-none">
        <View style={[styles.controlStack, { backgroundColor: t.colors.surface, borderColor: t.colors.border, borderRadius: t.radii.md }]}>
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

/**
 * The live map transform. Gestures change it many times a frame; React hears about it at most
 * once per animation frame (or at once for a jump like "fit").
 */
class ViewController {
  private view: View3 = { x: 0, y: 0, k: 1 };
  private frame: number | null = null;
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

  pan(dx: number, dy: number): void {
    if (this.pinching) return;
    this.set({ ...this.view, x: this.view.x + dx, y: this.view.y + dy });
  }

  pinchStart(fx: number, fy: number): void {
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
    const v = this.view;
    const k = clampK(v.k * factor);
    const gx = (sx - v.x) / v.k;
    const gy = (sy - v.y) / v.k;
    this.set({ k, x: sx - gx * k, y: sy - gy * k });
  }

  dispose(): void {
    this.cancelFrame();
  }

  private cancelFrame(): void {
    if (this.frame != null) cancelAnimationFrame(this.frame);
    this.frame = null;
  }
}

/** Pan + pinch together; a tap opens a page; a double tap fits the map. */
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

const EdgeLayer = memo(function EdgeLayer({ d, color }: { d: string; color: string }) {
  if (!d) return null;
  return <Path d={d} stroke={color} strokeOpacity={0.45} strokeWidth={1} vectorEffect="non-scaling-stroke" fill="none" />;
});

const DotLayer = memo(function DotLayer({
  paths,
  rings,
  ringColor,
}: {
  paths: [string, string][];
  rings: { cx: number; cy: number; r: number }[];
  ringColor: string;
}) {
  return (
    <G>
      {paths.map(([color, d]) => (
        <Path key={color} d={d} fill={color} />
      ))}
      {rings.map((r, i) => (
        <Circle key={i} cx={r.cx} cy={r.cy} r={r.r} stroke={ringColor} strokeWidth={2} fill="none" vectorEffect="non-scaling-stroke" />
      ))}
    </G>
  );
});

const LabelLayer = memo(function LabelLayer({
  items,
  font,
  color,
  muted,
}: {
  items: { key: string; x: number; y: number; text: string; main: boolean }[];
  font: number;
  color: string;
  muted: string;
}) {
  return (
    <G>
      {items.map((l) => (
        <SvgText
          key={l.key}
          x={l.x}
          y={l.y}
          fontSize={l.main ? font : font * 0.92}
          fontFamily={LABEL_FONT}
          fontWeight={l.main ? '600' : '400'}
          fill={l.main ? color : muted}
          textAnchor="middle"
        >
          {l.text}
        </SvgText>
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
