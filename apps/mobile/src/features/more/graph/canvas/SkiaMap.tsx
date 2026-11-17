/**
 * The map canvas (MAP.md 5 and 6): one Skia canvas, a camera in shared values (UI thread), layer
 * pictures re-recorded only when the zoom bucket changes, names drawn per frame from a set chosen
 * per bucket, taps matched with quadtrees. Default export (loaded lazily on web, after CanvasKit).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, StyleSheet, View, type AccessibilityActionEvent, type LayoutChangeEvent } from 'react-native';
import { Canvas, Group, Paint, Picture, Rect, Skia, createPicture } from '@shopify/react-native-skia';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import {
  Easing,
  cancelAnimation,
  useAnimatedReaction,
  useDerivedValue,
  useSharedValue,
  withDecay,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';
import { useTheme } from '@/src/theme';
import type { MapCamera, MapCanvasProps, MapScene } from '../mapTypes';
import {
  clamp,
  clampTranslate,
  clearMidY,
  fitCamera,
  fitZoom,
  frameCamera,
  fromCamera,
  glideAt,
  makeGlide,
  toCamera,
  zoomAt,
  type Bounds,
  type Glide,
  type Viewport,
} from './camera';
import { buildHitIndex, hitTest, type HitIndex } from './hit';
import { EMPTY_LABELS, LabelCache, chooseFocusLabels, chooseLabels, drawLabels, labelPaints, useMapFonts } from './labels';
import {
  DOUBLE_TAP_MS,
  FADE_MS,
  FADE_MS_REDUCED,
  FIT_MS,
  FLY_MS,
  FRAME_K_MAX,
  FRAME_K_MIN,
  FRESH_MS,
  K_MAX,
  LOD_BIG,
  SMALL_MAP_PAGES,
  bucketOf,
  kMinFor,
  lodFor,
  smallMode,
  smallOpacity,
  type Lod,
} from './lod';
import { SceneGeometry, mapColors, neighboursOf, recordBase, recordFocus } from './pictures';

const IDLE_MS = 500;
/** Scene geometry replaced by a newer scene is freed this long after (only recording uses it). */
const RETIRE_MS = 600;
const EASE = Easing.inOut(Easing.cubic);
const NO_GLIDE: Glide = { fx: 0, fy: 0, fl: 0, tx: 0, ty: 0, tl: 0, bump: 0 };
/** Taps that move further than this (pt) are pans, not taps. */
const TAP_SLOP = 10;

/** Runs the last function given, `ms` after the last call. */
class Debouncer {
  private timer: ReturnType<typeof setTimeout> | null = null;
  constructor(private readonly ms: number) {}
  run(fn: () => void) {
    this.cancel();
    this.timer = setTimeout(() => {
      this.timer = null;
      fn();
    }, this.ms);
  }
  cancel() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

/**
 * Free the previous value's native memory once a newer one replaced it. Only for objects that
 * nothing draws directly: pictures and text blobs are left to the GC, because the canvas may still
 * draw a replaced one when a frame is late (freeing them crashed: "Cannot pass deleted object").
 * The current value is left to the GC on unmount.
 */
function useRetire<T>(value: T | null, free: (v: T) => void) {
  const prev = useRef<T | null>(null);
  useEffect(() => {
    const old = prev.current;
    prev.current = value;
    if (old && old !== value) setTimeout(() => free(old), RETIRE_MS);
  }, [value, free]);
}

const freeGeo = (g: SceneGeometry) => g.dispose();

/** Holds the latest value for callbacks made once (gestures). */
class Latest<T> {
  constructor(private value: T) {}
  get(): T {
    return this.value;
  }
  set(v: T) {
    this.value = v;
  }
}

type TapState = {
  hit: HitIndex;
  scene: MapScene;
  lod: Lod;
  neighbourSet: Set<number> | null;
  onTapNode: (id: string | null) => void;
};

/** Bounds of the bubbles that pass `keep` (all of them when none pass). */
function boundsOf(scene: MapScene, keep: (i: number) => boolean): Bounds {
  const { nodes } = scene.graph;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let pass = 0; pass < 2 && minX === Infinity; pass++) {
    for (let i = 0; i < nodes.length; i++) {
      if (pass === 0 && !keep(i)) continue;
      const r = nodes[i].r;
      const x = scene.x[i];
      const y = scene.y[i];
      if (x - r < minX) minX = x - r;
      if (y - r < minY) minY = y - r;
      if (x + r > maxX) maxX = x + r;
      if (y + r > maxY) maxY = y + r;
    }
  }
  if (minX === Infinity) return { minX: -100, minY: -100, maxX: 100, maxY: 100 };
  return { minX, minY, maxX, maxY };
}

export default function SkiaMap({
  scene,
  focusId,
  onTapNode,
  camera,
  initialCamera,
  onCameraIdle,
  insets,
  reduceMotion,
  accessibilityLabel,
}: MapCanvasProps) {
  const t = useTheme();
  const fonts = useMapFonts();
  const [size, setSize] = useState({ w: 0, h: 0 });

  // ---- camera (UI thread)
  const tx = useSharedValue(0);
  const ty = useSharedValue(0);
  const k = useSharedValue(1);
  const vp = useSharedValue<Viewport>({ w: 0, h: 0, top: insets.top, bottom: insets.bottom });
  /** Where panning may go (every bubble), and what "fit" shows (what is drawn at fit zoom). */
  const panBounds = useSharedValue<Bounds>({ minX: -100, minY: -100, maxX: 100, maxY: 100 });
  const fitBounds = useSharedValue<Bounds>({ minX: -100, minY: -100, maxX: 100, maxY: 100 });
  const kMin = useSharedValue(0.08);
  const lodSV = useSharedValue<Lod>(LOD_BIG);
  /** The camera has its first place (until then no zoom bucket is reported). */
  const ready = useSharedValue(false);
  /** The owner moved the map (stops the auto-fit while the first layout settles). */
  const touched = useSharedValue(false);
  const glide = useSharedValue<Glide>(NO_GLIDE);
  const gliding = useSharedValue(false);
  const progress = useSharedValue(1);
  const dim = useSharedValue(1);
  const fresh = useSharedValue(1);

  /** Null until the camera is first placed: nothing is recorded for a zoom that is never shown. */
  const [bucket, setBucket] = useState<number | null>(null);

  // ---- per scene
  const geo = useMemo(() => new SceneGeometry(scene), [scene]);
  const hit = useMemo(() => buildHitIndex(scene), [scene]);
  const smallMap = scene.graph.nodes.length < SMALL_MAP_PAGES;
  const sceneBounds = useMemo(() => boundsOf(scene, () => true), [scene]);
  // Fit shows what is drawn at fit zoom: main pages and You on a big map, everything on a small one.
  const sceneFit = useMemo(
    () => (smallMap ? sceneBounds : boundsOf(scene, (i) => scene.graph.nodes[i].tier === 0)),
    [scene, smallMap, sceneBounds],
  );
  // Text measurements depend on the graph, not the positions: settling scenes share them.
  const labelCache = useMemo(() => (fonts ? new LabelCache(scene.graph, fonts) : null), [scene.graph, fonts]);
  useRetire(geo, freeGeo);

  // Zoom thresholds for this map. The fit zoom ignores the peek card, so focusing never changes them.
  const fitK = size.w && size.h ? fitZoom(sceneFit, { w: size.w, h: size.h, top: insets.top, bottom: 16 }) : 0;
  const fitKey = Math.round(fitK * 100);
  const nodeCount = scene.graph.nodes.length;
  const lod = useMemo(() => lodFor(nodeCount, fitKey / 100), [nodeCount, fitKey]);

  const focus = focusId != null ? (scene.graph.index.get(focusId) ?? -1) : -1;
  const neighbours = useMemo(() => (focus >= 0 ? neighboursOf(scene, focus) : []), [scene, focus]);
  const neighbourSet = useMemo(() => (focus >= 0 ? new Set([focus, ...neighbours]) : null), [focus, neighbours]);

  // ---- per bucket / theme / focus
  const colors = useMemo(() => mapColors(t), [t]);
  const paints = useMemo(() => labelPaints(t), [t]);
  const base = useMemo(() => (bucket === null ? null : recordBase(geo, bucket, colors, lod)), [geo, bucket, colors, lod]);
  const focusPic = useMemo(
    () => (focus >= 0 && bucket !== null ? recordFocus(scene, focus, neighbours, bucket, colors) : null),
    [scene, focus, neighbours, bucket, colors],
  );
  // The unfocused set is kept while focused, so clearing focus is instant.
  const baseLabels = useMemo(
    () => (labelCache && bucket !== null ? chooseLabels(labelCache, scene, hit, bucket, lod, sceneFit) : EMPTY_LABELS),
    [labelCache, scene, hit, bucket, lod, sceneFit],
  );
  const focusLabels = useMemo(
    () => (labelCache && bucket !== null && focus >= 0 ? chooseFocusLabels(labelCache, scene, bucket, focus, neighbours) : null),
    [labelCache, scene, bucket, focus, neighbours],
  );
  const labels = focusLabels ?? baseLabels;

  // Keep the UI thread's copies of the viewport, bounds, zoom range and thresholds current.
  useEffect(() => {
    vp.set({ w: size.w, h: size.h, top: insets.top, bottom: insets.bottom });
  }, [vp, size.w, size.h, insets.top, insets.bottom]);
  useEffect(() => {
    panBounds.set(sceneBounds);
    fitBounds.set(sceneFit);
    if (fitK > 0) kMin.set(kMinFor(fitK));
  }, [panBounds, fitBounds, kMin, sceneBounds, sceneFit, fitK]);
  useEffect(() => {
    lodSV.set(lod);
  }, [lodSV, lod]);

  // ---- idle reporting (debounced, JS thread)
  const [idle] = useState(() => new Debouncer(IDLE_MS));
  const reportIdle = useCallback(() => {
    idle.run(() => {
      const v = vp.get();
      if (!v.w || !onCameraIdle) return;
      const c = toCamera({ tx: tx.get(), ty: ty.get(), k: k.get() }, v);
      onCameraIdle({ cx: Math.round(c.cx * 10) / 10, cy: Math.round(c.cy * 10) / 10, k: Math.round(c.k * 1000) / 1000 });
    });
  }, [idle, vp, tx, ty, k, onCameraIdle]);
  useEffect(() => () => idle.cancel(), [idle]);

  // ---- zoom bucket follows k (once the camera has its first place)
  useAnimatedReaction(
    () => (ready.get() ? bucketOf(k.get()) : null),
    (b, prev) => {
      if (b !== null && b !== prev) scheduleOnRN(setBucket, b);
    },
  );

  // ---- glides: (cx, cy, log k) interpolated on the UI thread, converted with the live insets
  useAnimatedReaction(
    () => progress.get(),
    (p) => {
      if (!gliding.get()) return;
      const c = glideAt(glide.get(), p);
      const tr = fromCamera(c, vp.get());
      tx.set(tr.tx);
      ty.set(tr.ty);
      k.set(tr.k);
    },
  );

  const stopAll = () => {
    'worklet';
    gliding.set(false);
    cancelAnimation(progress);
    cancelAnimation(tx);
    cancelAnimation(ty);
  };

  /** Move the camera to `to` (glide over `ms`, or jump when ms = 0). Works on both threads. */
  const moveTo = (to: MapCamera, ms: number) => {
    'worklet';
    stopAll();
    const v = vp.get();
    if (ms <= 0) {
      const tr = fromCamera(to, v);
      tx.set(tr.tx);
      ty.set(tr.ty);
      k.set(tr.k);
      scheduleOnRN(reportIdle);
      return;
    }
    const from = toCamera({ tx: tx.get(), ty: ty.get(), k: k.get() }, v);
    glide.set(makeGlide(from, to, v));
    gliding.set(true);
    progress.set(0);
    progress.set(
      withTiming(1, { duration: glide.get().bump > 0 ? Math.round(ms * 1.5) : ms, easing: EASE }, (done) => {
        if (done) {
          // Land exactly on the target: the reaction may never see p = 1 once `gliding` is off.
          const end = fromCamera(glideAt(glide.get(), 1), vp.get());
          tx.set(end.tx);
          ty.set(end.ty);
          k.set(end.k);
          gliding.set(false);
          scheduleOnRN(reportIdle);
        }
      }),
    );
  };

  // Camera moves asked for on the JS thread run on the UI thread: a shared value set from JS reaches
  // the UI thread later, and reading it back on JS in the same turn can return the old value (on iOS
  // the first auto-fit glided to the starting spiral's bounds instead of the settled map's).
  const fitNow = useCallback(
    (ms: number) => {
      scheduleOnUI(() => {
        'worklet';
        const v = vp.get();
        if (!v.w) return;
        moveTo(fitCamera(fitBounds.get(), v, kMin.get(), K_MAX), ms);
      });
    },
    // moveTo only touches shared values.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [vp, fitBounds, kMin],
  );

  // ---- first placement, and auto-fit while the first layout settles
  const placed = useRef(false);
  const settlingBefore = useRef(false);
  useEffect(() => {
    if (!size.w || !size.h) return;
    const v = { w: size.w, h: size.h, top: insets.top, bottom: insets.bottom };
    vp.set(v);
    panBounds.set(sceneBounds);
    fitBounds.set(sceneFit);
    const kLo = kMinFor(fitZoom(sceneFit, v));
    kMin.set(kLo);
    if (!placed.current) {
      placed.current = true;
      const saved = !!initialCamera && Number.isFinite(initialCamera.k);
      // A saved place wins over fitting the map while it settles.
      if (saved) touched.set(true);
      const start =
        initialCamera && saved
          ? { ...initialCamera, k: Math.min(K_MAX, Math.max(kLo, initialCamera.k)) }
          : fitCamera(sceneFit, v, kLo, K_MAX);
      // A stale saved place (an older map) must not open on empty space.
      const tr = clampTranslate(fromCamera(start, v), sceneBounds, v);
      tx.set(tr.tx);
      ty.set(tr.ty);
      k.set(tr.k);
      setBucket(bucketOf(tr.k));
      ready.set(true);
      settlingBefore.current = scene.settling;
      return;
    }
    // Keep fitting while the first layout settles, including its final scene.
    const wasSettling = settlingBefore.current;
    settlingBefore.current = scene.settling;
    if ((scene.settling || wasSettling) && !touched.get()) fitNow(reduceMotion ? 0 : 240);
    // Only on new scenes and size changes; insets are followed live by the glide/viewport.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene, size.w, size.h]);

  // ---- new pages fade in; the fade's layer is used only while it runs
  const [freshDone, setFreshDone] = useState<MapScene | null>(null);
  useEffect(() => {
    if (!scene.fresh.size) return;
    const s = scene;
    const done = () => setFreshDone(s);
    fresh.set(0);
    fresh.set(
      withTiming(1, { duration: FRESH_MS }, (finished) => {
        if (finished) scheduleOnRN(done);
      }),
    );
  }, [scene, fresh]);
  const freshFading = scene.fresh.size > 0 && freshDone !== scene;

  // ---- focus dims the rest
  useEffect(() => {
    dim.set(withTiming(focus >= 0 ? colors.dim : 1, { duration: reduceMotion ? FADE_MS_REDUCED : FADE_MS }));
  }, [focus, colors.dim, dim, reduceMotion]);

  /**
   * Frame page i and its neighbours (not You or the Assistant, which link to everything) in the
   * clear area: zoom in [0.6, 2], never further out than half the current zoom.
   */
  const lastFramed = useRef(-1);
  const frame = (i: number) => {
    lastFramed.current = i;
    const { nodes } = scene.graph;
    const tierOne = nodes[i].tier === 1;
    const group = [i, ...neighboursOf(scene, i).filter((o) => !nodes[o].is_self && !nodes[o].is_agent)];
    const many = group.length > 1;
    const inGroup = new Set(group);
    const b = boundsOf(scene, (j) => inGroup.has(j));
    const fx = scene.x[i];
    const fy = scene.y[i];
    const ms = reduceMotion ? 0 : FLY_MS;
    // The zoom limits depend on the live camera: read it on the UI thread.
    scheduleOnUI(() => {
      'worklet';
      const v = vp.get();
      if (!v.w) return;
      const k0 = k.get();
      const kLo = Math.max(FRAME_K_MIN, k0 * 0.5, kMin.get());
      // Alone, or very close neighbours: no big jump in, just enough to see the page.
      const kAlone = Math.max(k0, tierOne ? 1.2 : 0.8);
      const kHi = Math.max(kLo, Math.min(FRAME_K_MAX, K_MAX, many ? Math.max(kAlone, k0 * 2) : kAlone));
      moveTo(frameCamera(b, fx, fy, v, kLo, kHi), ms);
    });
  };

  // ---- camera requests from the screen (once per nonce)
  const handledNonce = useRef<number | null>(null);
  useEffect(() => {
    if (!camera || !size.w || handledNonce.current === camera.nonce) return;
    handledNonce.current = camera.nonce;
    touched.set(true);
    if (camera.kind === 'fit') {
      fitNow(reduceMotion ? 0 : FIT_MS);
      return;
    }
    const i = scene.graph.index.get(camera.id);
    if (i !== undefined) frame(i);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camera, size.w, scene]);

  // ---- a newly focused page (tap or search) is framed with its neighbours
  useEffect(() => {
    if (focus < 0) {
      lastFramed.current = -1;
      return;
    }
    if (lastFramed.current === focus || !size.w) return;
    touched.set(true);
    frame(focus);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);

  // ---- taps (JS thread). The latest scene and handlers live in one box updated after each
  // render, so the gestures are built once instead of on every settling scene and focus change.
  const [tapBox] = useState(() => new Latest<TapState>({ hit, scene, lod, neighbourSet, onTapNode }));
  useEffect(() => {
    tapBox.set({ hit, scene, lod, neighbourSet, onTapNode });
  }, [tapBox, hit, scene, lod, neighbourSet, onTapNode]);
  // The camera comes with the tap, read on the UI thread when it happened: the JS thread's copy of
  // the shared values can lag (on web it never saw the first placement).
  const onTapAt = useCallback(
    (px: number, py: number, X: number, Y: number, kk: number) => {
      const s = tapBox.get();
      const i = hitTest(s.hit, s.scene, (px - X) / kk, (py - Y) / kk, kk, s.lod, s.neighbourSet);
      s.onTapNode(i >= 0 ? s.scene.graph.nodes[i].id : null);
    },
    [tapBox],
  );

  const markTouched = () => {
    'worklet';
    touched.set(true);
    stopAll();
  };

  const gesture = useMemo(() => {
    const pan = Gesture.Pan()
      .averageTouches(true)
      .onStart(() => {
        markTouched();
      })
      .onChange((e) => {
        const tr = clampTranslate({ tx: tx.get() + e.changeX, ty: ty.get() + e.changeY, k: k.get() }, panBounds.get(), vp.get());
        tx.set(tr.tx);
        ty.set(tr.ty);
      })
      .onEnd((e) => {
        const v = vp.get();
        const b = panBounds.get();
        const kk = k.get();
        const mid = clearMidY(v);
        let doneCount = 0;
        const done = () => {
          'worklet';
          doneCount += 1;
          if (doneCount === 2) scheduleOnRN(reportIdle);
        };
        tx.set(withDecay({ velocity: e.velocityX, clamp: [v.w / 2 - b.maxX * kk, v.w / 2 - b.minX * kk] }, done));
        ty.set(withDecay({ velocity: e.velocityY, clamp: [mid - b.maxY * kk, mid - b.minY * kk] }, done));
      });

    // Pinch only zooms around the focal point; moving the fingers is the pan's job (it follows
    // their midpoint), so the map is not moved twice.
    const pinch = Gesture.Pinch()
      .onStart(() => {
        markTouched();
      })
      .onChange((e) => {
        const z = zoomAt({ tx: tx.get(), ty: ty.get(), k: k.get() }, e.scaleChange, e.focalX, e.focalY, kMin.get(), K_MAX);
        const tr = clampTranslate(z, panBounds.get(), vp.get());
        tx.set(tr.tx);
        ty.set(tr.ty);
        k.set(tr.k);
      })
      .onEnd(() => {
        scheduleOnRN(reportIdle);
      });

    const doubleTap = Gesture.Tap()
      .numberOfTaps(2)
      .maxDelay(200)
      .maxDistance(TAP_SLOP)
      .onEnd((e, ok) => {
        if (!ok || !ready.get()) return;
        touched.set(true);
        const z = zoomAt({ tx: tx.get(), ty: ty.get(), k: k.get() }, 2, e.x, e.y, kMin.get(), K_MAX);
        moveTo(toCamera(z, vp.get()), reduceMotion ? 0 : DOUBLE_TAP_MS);
      });

    const singleTap = Gesture.Tap()
      .maxDuration(300)
      .maxDistance(TAP_SLOP)
      .onEnd((e, ok) => {
        if (!ok) return;
        touched.set(true);
        if (!ready.get()) return; // not placed yet: there is nothing to tap
        scheduleOnRN(onTapAt, e.x, e.y, tx.get(), ty.get(), k.get());
      });

    // Taps fail once the finger moves more than TAP_SLOP, so a drag is never also a tap. (Making the
    // taps wait for the pan to fail, Gesture.Exclusive(pan + pinch, taps), stopped taps on web.)
    return Gesture.Simultaneous(Gesture.Simultaneous(pan, pinch), Gesture.Exclusive(doubleTap, singleTap));
    // The worklet helpers only touch shared values.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onTapAt, reduceMotion, reportIdle]);

  // ---- web: wheel / trackpad zoom around the pointer (pinch on a trackpad arrives with ctrlKey)
  const box = useRef<View>(null);
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const el = box.current as unknown as HTMLElement | null;
    if (!el || typeof el.addEventListener !== 'function') return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      touched.set(true);
      gliding.set(false);
      cancelAnimation(progress);
      cancelAnimation(tx);
      cancelAnimation(ty);
      const rect = el.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const cur = { tx: tx.get(), ty: ty.get(), k: k.get() };
      const next =
        e.ctrlKey || Math.abs(e.deltaY) >= 40 || e.deltaMode !== 0
          ? zoomAt(cur, clamp(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), 0.8, 1.25), px, py, kMin.get(), K_MAX)
          : { tx: cur.tx - e.deltaX, ty: cur.ty - e.deltaY, k: cur.k }; // two-finger scroll pans
      const tr = clampTranslate(next, panBounds.get(), vp.get());
      tx.set(tr.tx);
      ty.set(tr.ty);
      k.set(tr.k);
      reportIdle();
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [tx, ty, k, kMin, panBounds, vp, touched, gliding, progress, reportIdle]);

  // ---- VoiceOver: the canvas is one adjustable element; increment / decrement zoom
  const onAccessibilityAction = (e: AccessibilityActionEvent) => {
    const name = e.nativeEvent.actionName;
    if (name !== 'increment' && name !== 'decrement') return;
    touched.set(true);
    const factor = name === 'increment' ? 1.5 : 1 / 1.5;
    const ms = reduceMotion ? 0 : DOUBLE_TAP_MS;
    scheduleOnUI(() => {
      'worklet';
      const v = vp.get();
      const z = zoomAt({ tx: tx.get(), ty: ty.get(), k: k.get() }, factor, v.w / 2, clearMidY(v), kMin.get(), K_MAX);
      moveTo(toCamera(z, v), ms);
    });
  };

  // ---- derived drawing values (UI thread)
  const transform = useDerivedValue(() => [{ translateX: tx.get() }, { translateY: ty.get() }, { scale: k.get() }]);
  // Focus dimming: a background-coloured veil over the base layers (no layer needed).
  const veil = useDerivedValue(() => 1 - dim.get());
  const smallAlpha = useDerivedValue(() => smallOpacity(k.get(), lodSV.get()));
  const viewRect = useMemo(() => Skia.XYWHRect(0, 0, Math.max(1, size.w), Math.max(1, size.h)), [size.w, size.h]);
  const labelPic = useDerivedValue(() => {
    const kk = k.get();
    const X = tx.get();
    const Y = ty.get();
    return createPicture((canvas) => {
      drawLabels(canvas, labels, paints, X, Y, kk, size.w, size.h);
    }, viewRect);
  }, [labels, paints, size.w, size.h, viewRect]);

  const onLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    if (width !== size.w || height !== size.h) setSize({ w: width, h: height });
  };

  // Layers only where something fades: small things between their thresholds, new pages while they appear.
  const small = base && bucket !== null ? smallMode(bucket, lod) : 'none';
  const freshSmall = base && small !== 'none' && scene.fresh.size > 0 ? <Picture picture={base.fresh1} /> : null;
  const smallPics = base ? (
    <>
      <Picture picture={base.small} />
      {freshSmall && freshFading ? <Group layer={<Paint opacity={fresh} />}>{freshSmall}</Group> : freshSmall}
    </>
  ) : null;
  const fresh0 = base && scene.fresh.size > 0 ? <Picture picture={base.fresh0} /> : null;

  return (
    <GestureDetector gesture={gesture}>
      <View
        ref={box}
        collapsable={false}
        style={[styles.fill, { backgroundColor: t.colors.bg }]}
        onLayout={onLayout}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={accessibilityLabel}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={onAccessibilityAction}
      >
        {size.w > 0 && size.h > 0 && base ? (
          <Canvas style={styles.fill} pointerEvents="none">
            <Group transform={transform}>
              <Picture picture={base.lines0} />
              {small === 'full' ? smallPics : small === 'fade' ? <Group layer={<Paint opacity={smallAlpha} />}>{smallPics}</Group> : null}
              <Picture picture={base.nodes0} />
              {fresh0 && freshFading ? <Group layer={<Paint opacity={fresh} />}>{fresh0}</Group> : fresh0}
            </Group>
            <Rect x={0} y={0} width={size.w} height={size.h} color={t.colors.bg} opacity={veil} />
            {focusPic ? (
              <Group transform={transform}>
                <Picture picture={focusPic} />
              </Group>
            ) : null}
            <Picture picture={labelPic} />
          </Canvas>
        ) : null}
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, overflow: 'hidden' },
});
