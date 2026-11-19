import { useEffect, useMemo, useState } from 'react';
import { PixelRatio, Platform, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { isDevice } from 'expo-device';
import { GLView, type ExpoWebGLRenderingContext } from 'expo-gl';
import { Gesture, GestureDetector, type ComposedGesture } from 'react-native-gesture-handler';
import { useIsFocused } from 'expo-router';
import { useTheme } from '@/src/theme';
import type { CameraRequest, MapCamera, MapCanvasProps, MapScene } from '../mapTypes';
import { MapEngine, type EngineColors, type EngineFonts } from './engine';
import { useLabelFonts } from './useLabelFonts';

const IDLE_MS = 500;
/** How long to keep drawing after the surface appears, resizes or comes back into view. */
const WARM_UP_MS = 1000;
const REBUILD_AFTER_MS = [400, 1500];
const SIMULATOR = Platform.OS === 'ios' && !isDevice;
/** Smooth edges on phones; the Simulator's emulated GPU is five times slower with them. */
const MSAA = SIMULATOR ? 0 : 4;

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** WebGL settings expo-gl does not have; three.js sets them on every texture upload. */
function quietPixelStore(gl: ExpoWebGLRenderingContext) {
  if (Platform.OS === 'web') return;
  const ignore = new Set([0x9240 /* FLIP_Y */, 0x9241 /* PREMULTIPLY_ALPHA */, 0x9243 /* COLORSPACE_CONVERSION */]);
  const original = gl.pixelStorei.bind(gl);
  gl.pixelStorei = (pname: number, param: number | boolean) => {
    if (!ignore.has(pname)) original(pname, param as number);
  };
}

type Live = {
  onTapNode: (id: string | null) => void;
  onCameraIdle?: (c: MapCamera) => void;
  focused: boolean;
  scene: MapScene;
  reduceMotion: boolean;
};

/**
 * Everything that lives as long as the map view: the engine, the render loop and the gestures.
 * Made once per view; the component hands it the latest props.
 */
class MapController {
  engine: MapEngine | null = null;
  live: Live;
  private size = { w: 0, h: 0 };
  private alive = true;
  private savedAt = 0;
  private pointers = 1;
  private pinchStart = 0;
  private firstScene = true;
  private lastNonce = -1;
  readonly gesture: ComposedGesture;
  private onReady: () => void;
  private failed = false;
  /** The engine whose frame loop is running (null: stopped, at rest or hidden). */
  private looping: MapEngine | null = null;
  private scene: MapScene | null = null;
  private focusId: string | null = null;
  private filterKinds: readonly string[] = [];
  private fonts: EngineFonts | null = null;
  private insets = { top: 0, bottom: 0 };

  constructor(live: Live, private colors: EngineColors, onReady: () => void) {
    this.live = live;
    this.onReady = onReady;
    // Gesture callbacks are rewritten by the Reanimated Babel plugin, which drops `this`
    // (every touch crashed with "Cannot read property 'engine' of undefined"): use a local.
    const ctl = this;
    const pan = Gesture.Pan()
      .runOnJS(true)
      .minDistance(3)
      .averageTouches(true)
      .maxPointers(2)
      .onStart(() => ctl.engine?.touch())
      .onChange((e) => {
        if (!ctl.engine) return;
        ctl.pointers = e.numberOfPointers;
        if (e.numberOfPointers >= 2) ctl.engine.pan(e.changeX, e.changeY);
        else ctl.engine.rotate(e.changeX, e.changeY);
      })
      .onEnd((e) => {
        if (ctl.pointers < 2) ctl.engine?.fling(e.velocityX, e.velocityY);
      });
    const pinch = Gesture.Pinch()
      .runOnJS(true)
      .onStart(() => {
        if (!ctl.engine) return;
        ctl.engine.touch();
        ctl.pinchStart = ctl.engine.cam.dist;
      })
      .onChange((e) => {
        if (e.scale > 0) ctl.engine?.zoomTo(ctl.pinchStart / e.scale, e.focalX, e.focalY);
      });
    const tap = Gesture.Tap()
      .runOnJS(true)
      .maxDistance(10)
      .onEnd((e, success) => {
        if (!success || !ctl.engine) return;
        const s = ctl.live.scene;
        const h = ctl.engine.hit(e.x, e.y);
        if (h && 'island' in h) {
          // An island's name: fly in until its pages are named.
          const to = ctl.engine.cameraForIsland(h.island);
          if (to) {
            ctl.engine.touch();
            ctl.engine.flyTo(to, ctl.live.reduceMotion);
          }
          return;
        }
        const i = h ? h.node : -1;
        ctl.live.onTapNode(i >= 0 && i < s.graph.nodes.length ? s.graph.nodes[i].id : null);
      });
    this.gesture = Gesture.Race(Gesture.Simultaneous(pan, pinch), tap);
  }

  attach(gl: ExpoWebGLRenderingContext) {
    quietPixelStore(gl);
    // expo-gl can hand over a new context after the first (a context swap): everything is built
    // again on it, from what the old engine showed.
    const old = this.engine;
    const engine = new MapEngine(gl as unknown as WebGL2RenderingContext, this.colors);
    engine.lightMotion = SIMULATOR;
    if (this.size.w && this.size.h) engine.setSize(this.size.w, this.size.h, PixelRatio.get());
    engine.setInsets(this.insets);
    engine.setFonts(this.fonts);
    if (this.scene) engine.setScene(this.scene);
    if (old) {
      engine.setCamera(old.cam);
      engine.touched = old.touched;
      old.dispose();
    }
    engine.setFilter(this.filterKinds);
    if (this.scene) engine.setFocus(this.focusId ? (this.scene.graph.index.get(this.focusId) ?? -1) : -1);
    this.engine = engine;
    // expo-gl may drop frames drawn before its surface is ready: keep drawing for a moment.
    engine.keepDrawing(WARM_UP_MS);
    if (__DEV__ && Platform.OS === 'web') (globalThis as { __map?: MapController }).__map = this;
    // Frames run only while there is something to draw (motion, fades, a new scene, warm-up) or
    // a camera to save; at rest, or while the tab is hidden, the loop stops, and the engine
    // starts it again (onWake) when anything changes.
    const loop = () => {
      if (!this.alive || this.engine !== engine || !this.live.focused) {
        if (this.looping === engine) this.looping = null;
        return;
      }
      let more = false;
      const before = engine.renderer.info.render.frame;
      try {
        more = engine.frame();
      } catch (err) {
        // One bad frame must not stop the map; it is reported once.
        if (!this.failed) {
          this.failed = true;
          console.error('[map]', err);
        }
      }
      if (engine.renderer.info.render.frame !== before) gl.endFrameEXP();
      // Save the camera once it has come to rest.
      if (engine.movedAt > this.savedAt && !engine.isMoving() && now() - engine.movedAt > IDLE_MS) {
        this.savedAt = engine.movedAt;
        this.live.onCameraIdle?.({ ...engine.cam });
      }
      if (more || engine.wantsFrame() || engine.movedAt > this.savedAt) requestAnimationFrame(loop);
      else this.looping = null;
    };
    const wake = () => {
      if (!this.alive || this.engine !== engine || this.looping === engine) return;
      this.looping = engine;
      requestAnimationFrame(loop);
    };
    engine.onWake = wake;
    wake();
    if (Platform.OS !== 'web') {
      // On iOS, buffers made in the first moments of an expo-gl context can be lost (the map
      // then stays blank): make them again once the context has settled.
      for (const ms of REBUILD_AFTER_MS) {
        setTimeout(() => {
          if (this.alive && this.engine === engine) {
            engine.rebuild();
            engine.keepDrawing(WARM_UP_MS);
          }
        }, ms);
      }
    }
    this.onReady();
  }

  setInsets(insets: { top: number; bottom: number }) {
    this.insets = insets;
    this.engine?.setInsets(insets);
  }

  setLive(live: Live) {
    // Coming back to the tab: draw again (frames are not drawn while it is hidden).
    if (live.focused && !this.live.focused) this.engine?.keepDrawing(WARM_UP_MS);
    this.live = live;
  }

  layout(w: number, h: number) {
    this.size = { w, h };
    this.engine?.setSize(w, h, PixelRatio.get());
    this.engine?.keepDrawing(WARM_UP_MS);
  }

  setColors(c: EngineColors) {
    this.colors = c;
    this.engine?.setColors(c);
  }

  setFonts(f: EngineFonts | null) {
    this.fonts = f;
    this.engine?.setFonts(f);
  }

  setScene(scene: MapScene, initialCamera: MapCamera | null | undefined) {
    this.scene = scene;
    const engine = this.engine;
    if (!engine) return;
    engine.setScene(scene);
    if (this.firstScene) {
      this.firstScene = false;
      if (initialCamera && !scene.settling) {
        engine.setCamera(initialCamera);
        engine.touched = true; // it was left like this: do not turn it on its own
      } else engine.setCamera(engine.fitCamera());
    } else if (!engine.touched && scene.settling) {
      engine.setCamera(engine.fitCamera());
    }
  }

  setFilter(kinds: readonly string[]) {
    this.filterKinds = kinds;
    this.engine?.setFilter(kinds);
  }

  setFocus(scene: MapScene, focusId: string | null) {
    this.focusId = focusId;
    this.engine?.setFocus(focusId ? (scene.graph.index.get(focusId) ?? -1) : -1);
  }

  request(scene: MapScene, camera: CameraRequest | null, reduceMotion: boolean) {
    const engine = this.engine;
    if (!engine || !camera || camera.nonce === this.lastNonce) return;
    this.lastNonce = camera.nonce;
    engine.touch();
    if (camera.kind === 'fit') engine.flyTo(engine.fitCamera(), reduceMotion);
    else {
      const to = engine.cameraFor(scene.graph.index.get(camera.id) ?? -1);
      if (to) engine.flyTo(to, reduceMotion);
    }
  }

  /** Mouse wheel and trackpad zoom, on web. */
  wheel(e: WheelEvent, el: HTMLElement) {
    if (!this.engine) return;
    e.preventDefault();
    this.engine.touch();
    const rect = el.getBoundingClientRect();
    this.engine.zoomTo(this.engine.cam.dist * Math.exp(e.deltaY * 0.0015), e.clientX - rect.left, e.clientY - rect.top);
  }

  dispose() {
    this.alive = false;
    this.engine?.dispose();
    this.engine = null;
  }
}

/**
 * The map in 3D (MAP.md): drag to turn it, pinch to zoom, two fingers to move, tap a bubble.
 * Drawn by MapEngine through expo-gl.
 */
export default function GLMap({
  scene,
  focusId,
  filterKinds,
  onTapNode,
  camera,
  initialCamera,
  onCameraIdle,
  insets,
  reduceMotion,
  accessibilityLabel,
}: MapCanvasProps) {
  const t = useTheme();
  const fonts = useLabelFonts();
  const focused = useIsFocused();
  const [ready, setReady] = useState(false);

  const colors: EngineColors = useMemo(
    () => ({
      bg: t.colors.bg,
      text: t.colors.text,
      muted: t.colors.textMuted,
      line: t.colors.textFaint,
      accent: t.colors.accent,
      self: t.colors.text,
      kind: (k: string) => t.kind(k).color,
    }),
    [t],
  );
  const [ctl] = useState(() => new MapController({ onTapNode, onCameraIdle, focused, scene, reduceMotion }, colors, () => setReady(true)));

  useEffect(() => {
    ctl.setLive({ onTapNode, onCameraIdle, focused, scene, reduceMotion });
  });
  useEffect(() => () => ctl.dispose(), [ctl]);
  useEffect(() => {
    if (ready) ctl.setColors(colors);
  }, [ctl, ready, colors]);
  useEffect(() => {
    if (ready) ctl.setFonts(fonts);
  }, [ctl, ready, fonts]);
  useEffect(() => {
    if (ready) ctl.setInsets({ top: insets.top, bottom: insets.bottom });
  }, [ctl, ready, insets.top, insets.bottom]);
  useEffect(() => {
    if (ready) ctl.setScene(scene, initialCamera);
  }, [ctl, ready, scene]); // eslint-disable-line react-hooks/exhaustive-deps -- the first camera is used once
  const filterKey = filterKinds.join('|');
  useEffect(() => {
    if (ready) ctl.setFilter(filterKey ? filterKey.split('|') : []);
  }, [ctl, ready, filterKey]);
  useEffect(() => {
    if (ready) ctl.setFocus(scene, focusId);
  }, [ctl, ready, focusId, scene]);
  useEffect(() => {
    if (ready) ctl.request(scene, camera, reduceMotion);
  }, [ctl, ready, camera, scene, reduceMotion]);

  // Mouse wheel on web.
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [viewRef] = useState(() => (v: View | null) => {
    if (Platform.OS === 'web') setEl(v as unknown as HTMLElement | null);
  });
  useEffect(() => {
    if (Platform.OS !== 'web' || !el?.addEventListener) return;
    const onWheel = (e: WheelEvent) => ctl.wheel(e, el);
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [ctl, el]);

  // The GL view sits outside the gesture detector, under a transparent touch layer: expo-gl stops
  // presenting frames for good once its view is moved in the hierarchy, which wrapping it can do.
  return (
    <View
      ref={viewRef}
      style={[styles.fill, { backgroundColor: t.colors.bg }]}
      onLayout={(e: LayoutChangeEvent) => ctl.layout(e.nativeEvent.layout.width, e.nativeEvent.layout.height)}
      collapsable={false}
    >
      <GLView style={StyleSheet.absoluteFill} onContextCreate={(gl) => ctl.attach(gl)} msaaSamples={MSAA} />
      <GestureDetector gesture={ctl.gesture}>
        <View
          style={StyleSheet.absoluteFill}
          accessible
          accessibilityRole="image"
          accessibilityLabel={accessibilityLabel}
          collapsable={false}
        />
      </GestureDetector>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
});
