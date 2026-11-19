import * as THREE from 'three';
import type { MapCamera, MapInsets, MapScene } from '../mapTypes';
import {
  DIST_MIN,
  FOV,
  PITCH_DEFAULT,
  PITCH_MAX,
  PITCH_MIN,
  TURN_PER_PT,
  boundsOf,
  clamp,
  easeInOut,
  eyeOf,
  fitDistance,
  lerpCamera,
  screenAxes,
} from './orbit';
import { islandsOf } from '../layoutEngine';
import { rasterLabel, type LabelFont } from './rasterLabel';

/**
 * The 3D map, drawn with three.js. Everything heavy is drawn in a few calls whatever the size of
 * the map: one instanced mesh for the main bubbles, one for the small ones, one buffer of lines.
 * Names are textures drawn on demand for the pages that matter on screen right now (nearest and
 * most connected first, never overlapping), at most MAX_LABELS at a time.
 *
 * The engine only draws when something changed (the camera moved, a name faded, the scene
 * changed), so a still map costs nothing.
 */

export type EngineColors = {
  bg: string;
  text: string;
  muted: string;
  line: string;
  accent: string;
  self: string;
  kind: (kind: string) => string;
};

export type EngineFonts = {
  main: LabelFont;
  small: LabelFont;
  self: LabelFont;
  focus: LabelFont;
  /** Island names, by how big the island is. */
  islandBig: LabelFont;
  island: LabelFont;
  islandSmall: LabelFont;
};
type LabelStyleName = keyof EngineFonts;

/** What a tap landed on: a page (its bubble or its name), or an island's name. */
export type MapHit = { node: number } | { island: number } | null;

const MAX_LABELS = 36;
/** New name textures drawn per frame at most, so moving never stutters. */
const RASTER_PER_FRAME = 6;
const LABEL_CACHE = 220;
const FADE_MS = 200;
const FLY_MS = 700;
/** Bubbles smaller than this on screen (pt radius) get no name, unless they matter. */
const NAME_MIN_MAIN = 2.6;
const NAME_MIN_SMALL = 5;
/** This many of the best connected pages are named even when small on screen (outside islands). */
const LANDMARKS = 40;
/**
 * Zoom levels. From far away an island shows only its name; once it is this big on screen
 * (radius, pt) its name gives way to its pages' names, best connected first, then smaller ones
 * as their bubbles grow, then the small things up close.
 */
const ISLAND_OPEN_PT = 80;
/** Island names on screen at once: this many with the whole map in view, up to ISLAND_NAMES_MAX zoomed in (biggest first). */
const ISLAND_NAMES = 10;
const ISLAND_NAMES_MAX = 20;
/** In an open island, its best connected pages up to this rank within it are named at any size. */
const ISLAND_LANDMARKS = 3;
const DIM = 0.9;
const LINE_OPACITY = 0.38;
const LINE_WIDTH_PT = 0.55;
const FOCUS_LINE_WIDTH_PT = 2;
/** Lines shorter than this stay clear; longer than LINE_LONG fade most of the way out. */
const LINE_SHORT = 140;
const LINE_LONG = 420;
const LONG_LINE_FADE = 0.85;
const LINE_OPACITY_FOCUS = 0.12;
/** With `lightMotion`, how long the map must rest before its lines come back. */
const LIGHT_REST_MS = 120;
const SPIN = 0.06; // rad/s while nobody has touched the map yet
const DECAY = 5; // fling slows by e^-DECAY per second

type LabelTex = { tex: THREE.DataTexture; w: number; h: number; used: number };
/** A group of pages with its own region of the map, and its name. Centre and radius in world units. */
type Island = { name: string; members: number[]; top: number[]; cx: number; cy: number; cz: number; r: number };
type Slot = {
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  /** A page index, or -1 - island for an island's name. */
  node: number;
  key: string;
  alpha: number;
  want: boolean;
};

/** Bubbles: one point each, sized to the sphere's size on screen. */
const BUBBLE_VERT = /* glsl */ `
attribute float aRadius;
attribute vec3 aColor;
uniform float uScale;
varying vec3 vColor;
varying float vDepth;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  vDepth = -mv.z;
  gl_PointSize = clamp(2.0 * aRadius * uScale / max(vDepth, 1.0), 2.5, 1024.0);
  vColor = aColor;
}`;

/** A lit sphere painted into the point (an impostor), fading into the background with distance. */
const BUBBLE_FRAG = /* glsl */ `
uniform vec3 uFogColor;
uniform float uFogNear;
uniform float uFogFar;
varying vec3 vColor;
varying float vDepth;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(p, p);
  if (r2 > 1.0) discard;
  vec3 n = vec3(p.x, -p.y, sqrt(1.0 - r2));
  float diffuse = max(dot(n, normalize(vec3(0.35, 0.55, 0.9))), 0.0);
  float spec = pow(max(dot(n, normalize(vec3(0.2, 0.45, 1.0))), 0.0), 24.0) * 0.25;
  vec3 c = vColor * (0.55 + 0.55 * diffuse) + spec;
  c *= mix(1.0, 0.82, smoothstep(0.8, 1.0, r2)); // a soft rim keeps neighbours apart
  float fog = smoothstep(uFogNear, uFogFar, vDepth);
  gl_FragColor = vec4(mix(c, uFogColor, fog), 1.0);
}`;

/**
 * Lines drawn as thin strips of two triangles each, widened on screen in the shader (GL lines
 * are 1 px everywhere and very slow on some GPUs). `aOther` is the line's other end; `aSide`
 * which edge of the strip this corner is on. Colour = uBase + uTint * aShade: for the map's lines
 * uBase is the background, uTint the line colour's step from it (times the opacity, lower while
 * focused or filtered) and aShade how much of that a line keeps (long lines fade), so focus,
 * filter and theme only change uniforms.
 */
const LINE_VERT = /* glsl */ `
attribute vec3 aOther;
attribute float aSide;
attribute float aShade;
uniform vec3 uBase;
uniform vec3 uTint;
uniform vec2 uRes;
uniform float uWidth;
uniform float uPr;
varying vec3 vColor;
varying float vDepth;
void main() {
  vec4 a = projectionMatrix * viewMatrix * vec4(position, 1.0);
  vec4 b = projectionMatrix * viewMatrix * vec4(aOther, 1.0);
  if (a.w <= 0.0 || b.w <= 0.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0); // a line reaching behind the camera is left out
    return;
  }
  vec2 sa = a.xy / a.w * uRes;
  vec2 sb = b.xy / b.w * uRes;
  vec2 dir = sb - sa;
  float len = length(dir);
  dir = len > 0.0001 ? dir / len : vec2(1.0, 0.0);
  vec2 normal = vec2(-dir.y, dir.x);
  a.xy += normal * aSide * uWidth * uPr * 2.0 / uRes * a.w; // pixels to clip space
  gl_Position = a;
  vColor = uBase + uTint * aShade;
  vDepth = a.w;
}`;

const LINE_FRAG = /* glsl */ `
uniform vec3 uFogColor;
uniform float uFogNear;
uniform float uFogFar;
varying vec3 vColor;
varying float vDepth;
void main() {
  gl_FragColor = vec4(mix(vColor, uFogColor, smoothstep(uFogNear, uFogFar, vDepth)), 1.0);
}`;

function lineMaterial(widthPt: number) {
  return new THREE.ShaderMaterial({
    vertexShader: LINE_VERT,
    fragmentShader: LINE_FRAG,
    uniforms: {
      uBase: { value: new THREE.Vector3(0, 0, 0) },
      uTint: { value: new THREE.Vector3(0, 0, 0) },
      uRes: { value: new THREE.Vector2(1, 1) },
      uWidth: { value: widthPt },
      uPr: { value: 1 },
      uFogColor: { value: new THREE.Vector3(1, 1, 1) },
      uFogNear: { value: 100 },
      uFogFar: { value: 1000 },
    },
    depthWrite: false,
  });
}

/**
 * Strips for `n` line segments: the sides and triangles, which never change. Where the ends are,
 * and the shades, are written by `fillStrips` (again in place when the pages move).
 */
function stripGeometry(n: number) {
  const side = new Float32Array(n * 4);
  const index = n * 4 <= 65536 ? new Uint16Array(n * 6) : new Uint32Array(n * 6);
  for (let k = 0; k < n; k++) {
    // Seen from the far end the strip's direction flips, so its sides do too.
    side[k * 4] = 0.5;
    side[k * 4 + 1] = -0.5;
    side[k * 4 + 2] = -0.5;
    side[k * 4 + 3] = 0.5;
    const b = k * 4;
    const o = k * 6;
    index[o] = b;
    index[o + 1] = b + 1;
    index[o + 2] = b + 2;
    index[o + 3] = b + 1;
    index[o + 4] = b + 3;
    index[o + 5] = b + 2;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 12), 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('aOther', new THREE.BufferAttribute(new Float32Array(n * 12), 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('aSide', new THREE.BufferAttribute(side, 1));
  geo.setAttribute('aShade', new THREE.BufferAttribute(new Float32Array(n * 4), 1).setUsage(THREE.DynamicDrawUsage));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  return geo;
}

/**
 * Write the ends of lines `list` (indexes into `edges`) into a strip geometry made for them, and
 * their shades: with `fade`, lines longer than LINE_SHORT keep less of their colour (between
 * groups, so neighbourhoods stay readable), down to 1 - LONG_LINE_FADE past LINE_LONG.
 */
function fillStrips(
  geo: THREE.BufferGeometry,
  list: ArrayLike<number>,
  edges: MapScene['graph']['edges'],
  x: Float32Array,
  y: Float32Array,
  z: Float32Array,
  fade: boolean,
) {
  const posAttr = geo.getAttribute('position') as THREE.BufferAttribute;
  const otherAttr = geo.getAttribute('aOther') as THREE.BufferAttribute;
  const shadeAttr = geo.getAttribute('aShade') as THREE.BufferAttribute;
  const position = posAttr.array as Float32Array;
  const other = otherAttr.array as Float32Array;
  const shade = shadeAttr.array as Float32Array;
  for (let k = 0; k < list.length; k++) {
    const e = edges[list[k]];
    const ax = x[e.s];
    const ay = y[e.s];
    const az = z[e.s];
    const bx = x[e.t];
    const by = y[e.t];
    const bz = z[e.t];
    const o = k * 12;
    // Corners 0 and 1 at the start (the other end is the end), 2 and 3 at the end.
    position[o] = ax;
    position[o + 1] = ay;
    position[o + 2] = az;
    position[o + 3] = ax;
    position[o + 4] = ay;
    position[o + 5] = az;
    position[o + 6] = bx;
    position[o + 7] = by;
    position[o + 8] = bz;
    position[o + 9] = bx;
    position[o + 10] = by;
    position[o + 11] = bz;
    other[o] = bx;
    other[o + 1] = by;
    other[o + 2] = bz;
    other[o + 3] = bx;
    other[o + 4] = by;
    other[o + 5] = bz;
    other[o + 6] = ax;
    other[o + 7] = ay;
    other[o + 8] = az;
    other[o + 9] = ax;
    other[o + 10] = ay;
    other[o + 11] = az;
    let a = 1;
    if (fade) {
      const len = Math.hypot(bx - ax, by - ay, bz - az);
      const f = clamp((len - LINE_SHORT) / (LINE_LONG - LINE_SHORT), 0, 1);
      a = 1 - LONG_LINE_FADE * f * f * (3 - 2 * f);
    }
    shade[k * 4] = a;
    shade[k * 4 + 1] = a;
    shade[k * 4 + 2] = a;
    shade[k * 4 + 3] = a;
  }
  posAttr.needsUpdate = true;
  otherAttr.needsUpdate = true;
  shadeAttr.needsUpdate = true;
}

/** The same geometry with new attribute objects over the same arrays: three.js makes new GL buffers for them. */
function freshGeometry(old: THREE.BufferGeometry) {
  const geo = new THREE.BufferGeometry();
  for (const name of Object.keys(old.attributes)) {
    const a = old.getAttribute(name) as THREE.BufferAttribute;
    geo.setAttribute(name, new THREE.BufferAttribute(a.array, a.itemSize).setUsage(a.usage));
  }
  const index = old.getIndex();
  if (index) geo.setIndex(new THREE.BufferAttribute(index.array, 1));
  old.dispose();
  return geo;
}

const LABEL_VERT = /* glsl */ `
uniform vec3 uCenter;
uniform vec2 uSize;
uniform float uOffset;
uniform vec2 uRes;
uniform float uPop;
varying vec2 vUv;
void main() {
  vec4 clip = projectionMatrix * viewMatrix * vec4(uCenter, 1.0);
  // A name grows into place as it fades in, around the point it hangs from.
  vec2 px = vec2(position.x * uSize.x, (position.y - 0.5) * uSize.y) * uPop - vec2(0.0, uOffset);
  clip.xy += px * 2.0 / uRes * clip.w;
  gl_Position = clip;
  vUv = vec2(position.x + 0.5, 0.5 - position.y);
}`;

const LABEL_FRAG = /* glsl */ `
uniform sampler2D uMap;
uniform float uAlpha;
varying vec2 vUv;
void main() {
  vec4 c = texture2D(uMap, vUv);
  float a = c.a * uAlpha;
  if (a < 0.01) discard;
  gl_FragColor = vec4(c.rgb, a);
}`;

export class MapEngine {
  readonly renderer: THREE.WebGLRenderer;
  private readonly scene3 = new THREE.Scene();
  private readonly camera3: THREE.PerspectiveCamera;
  private colors: EngineColors;
  private fonts: EngineFonts | null = null;

  /** Size in points and pixels per point. */
  private w = 1;
  private h = 1;
  private pr = 1;
  private insets: MapInsets = { top: 0, bottom: 0 };

  private data: MapScene | null = null;
  private signature = '';
  /** Every bubble: one point each, drawn as a lit sphere by BUBBLE_FRAG. */
  private bubbles: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  private lines: THREE.Mesh | null = null;
  private focusLines: THREE.Mesh | null = null;
  private readonly lineMat = lineMaterial(LINE_WIDTH_PT);
  private readonly focusLineMat = lineMaterial(FOCUS_LINE_WIDTH_PT);
  private readonly bubbleMat = new THREE.ShaderMaterial({
    vertexShader: BUBBLE_VERT,
    fragmentShader: BUBBLE_FRAG,
    uniforms: {
      uScale: { value: 1 },
      uFogColor: { value: new THREE.Vector3(1, 1, 1) },
      uFogNear: { value: 100 },
      uFogFar: { value: 1000 },
    },
  });

  private focus = -1;
  private neighbours = new Set<number>();
  /** Kinds shown in full (the colour key's filter); null: all. You are always shown. */
  private filter: Set<string> | null = null;

  // ---- screen positions of every page, from the last frame (for names and taps)
  private sx = new Float32Array(0);
  private sy = new Float32Array(0);
  private sr = new Float32Array(0);
  private sd = new Float32Array(0);

  // ---- islands, and where their centres are on screen
  private islands: Island[] = [];
  private islandOf: Int32Array = new Int32Array(0);
  /** Rank of a page within its island (0 = best connected), -1 outside islands. */
  private islandRank = new Int32Array(0);
  private isx = new Float32Array(0);
  private isy = new Float32Array(0);
  private isr = new Float32Array(0);
  private isd = new Float32Array(0);
  /** Pages in each island that pass the filter (all its pages when there is none). */
  private islandCount = new Int32Array(0);
  /** The names on screen now (x0, y0, x1, y1, what: page index or -1 - island), for taps. */
  private nameRects: number[] = [];
  private readonly viewProj = new THREE.Matrix4();

  // ---- names
  private readonly labelGeo = new THREE.PlaneGeometry(1, 1);
  private readonly labelTex = new Map<string, LabelTex>();
  /** Names that could not be drawn; not tried again. */
  private readonly unnamed = new Set<string>();
  private readonly slots: Slot[] = [];
  private frameNo = 0;

  // ---- camera
  cam: MapCamera = { tx: 0, ty: 0, tz: 0, dist: 600, yaw: 0.6, pitch: PITCH_DEFAULT };
  private fly: { from: MapCamera; to: MapCamera; start: number; ms: number } | null = null;
  private vel = { yaw: 0, pitch: 0 };
  /** False until the owner touches the map: the map turns slowly and keeps fitted while settling. */
  touched = false;
  /**
   * For slow GPUs (the iOS Simulator, where thousands of line strips cost ~30 ms a frame): hide
   * the lines while the map moves, show them again once it rests, and do not turn on its own.
   */
  lightMotion = false;
  /**
   * Called whenever the map needs drawing again (camera, scene, focus, fades...): the owner runs
   * its frame loop only while there is something to draw, and restarts it from here.
   */
  onWake: (() => void) | null = null;
  private needsDraw = true;
  private get dirty() {
    return this.needsDraw;
  }
  private set dirty(v: boolean) {
    this.needsDraw = v;
    if (v) this.onWake?.();
  }
  private drawUntil = 0;
  private lastFrame = 0;
  /** Last time the camera moved (ms); the screen saves the camera once it has rested. */
  movedAt = 0;

  constructor(gl: WebGL2RenderingContext, colors: EngineColors) {
    const canvas = {
      width: gl.drawingBufferWidth,
      height: gl.drawingBufferHeight,
      style: {},
      addEventListener: () => {},
      removeEventListener: () => {},
      clientHeight: gl.drawingBufferHeight,
      clientWidth: gl.drawingBufferWidth,
      getContext: () => gl,
    } as unknown as HTMLCanvasElement;
    this.renderer = new THREE.WebGLRenderer({ canvas, context: gl, antialias: true, alpha: false });
    this.renderer.setPixelRatio(1);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.camera3 = new THREE.PerspectiveCamera(FOV, 1, 1, 20000);
    this.colors = colors;


    this.setColors(colors);
  }

  // ------------------------------------------------------------------ setup

  setSize(wPt: number, hPt: number, pr: number) {
    this.w = Math.max(1, wPt);
    this.h = Math.max(1, hPt);
    this.pr = pr;
    this.renderer.setSize(Math.round(this.w * pr), Math.round(this.h * pr), false);
    this.camera3.aspect = this.w / this.h;
    this.applyViewOffset();
    this.dirty = true;
  }

  setInsets(insets: MapInsets) {
    if (insets.top === this.insets.top && insets.bottom === this.insets.bottom) return;
    this.insets = insets;
    this.applyViewOffset();
    this.dirty = true;
  }

  /** The clear area's centre is the camera's centre: shift the picture below the search bar. */
  private applyViewOffset() {
    const W = Math.round(this.w * this.pr);
    const H = Math.round(this.h * this.pr);
    const shift = ((this.insets.top - this.insets.bottom) / 2) * this.pr;
    this.camera3.setViewOffset(W, H, 0, -shift, W, H);
    this.camera3.updateProjectionMatrix();
  }

  setColors(c: EngineColors) {
    this.colors = c;
    const bg = new THREE.Color(c.bg);
    this.scene3.background = bg;
    this.scene3.fog = new THREE.Fog(bg, 100, 1000);
    this.clearLabels();
    this.paint();
    this.tintLines();
    this.dirty = true;
  }

  setFonts(f: EngineFonts | null) {
    this.fonts = f;
    this.clearLabels();
    this.dirty = true;
  }

  // ------------------------------------------------------------------ the scene

  setScene(s: MapScene) {
    const sameGraph = this.data?.graph === s.graph || this.signature === s.graph.signature;
    const prevGraph = this.data?.graph;
    this.data = s;
    this.sceneNo++;
    this.pageKeys = [];
    const n = s.graph.nodes.length;
    const newData = prevGraph !== s.graph;
    if (!sameGraph || !this.bubbles) {
      this.signature = s.graph.signature;
      this.build();
    } else {
      // Same pages and lines, maybe new names or tags: name the islands again.
      if (newData) this.findIslands();
      this.place();
      this.buildLines(); // in place, unless the lines themselves changed
    }
    if (this.sx.length !== n) {
      this.sx = new Float32Array(n);
      this.sy = new Float32Array(n);
      this.sr = new Float32Array(n);
      this.sd = new Float32Array(n);
    }
    if (this.focus >= n) this.setFocus(-1);
    this.dirty = true;
  }

  private build() {
    const s = this.data!;
    const n = s.graph.nodes.length;
    if (this.bubbles) {
      this.scene3.remove(this.bubbles);
      this.bubbles.geometry.dispose();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aRadius', new THREE.BufferAttribute(new Float32Array(n), 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage));
    this.bubbles = new THREE.Points(geo, this.bubbleMat);
    this.bubbles.frustumCulled = false;
    this.bubbles.renderOrder = 2; // over the lines (which do not write depth)
    this.scene3.add(this.bubbles);
    this.findIslands();
    this.place();
    this.paint();
    this.buildLines();
  }

  /** The islands of this graph and their names (once per new graph). */
  private findIslands() {
    const s = this.data!;
    const nodes = s.graph.nodes;
    const n = nodes.length;
    let found: { of: Int32Array; count: number };
    try {
      found = islandsOf(s.graph);
    } catch {
      found = { of: new Int32Array(n).fill(-1), count: 0 };
    }
    this.islandOf = found.of;
    this.islandRank = new Int32Array(n).fill(-1);
    const members: number[][] = Array.from({ length: found.count }, () => []);
    for (let i = 0; i < n; i++) if (found.of[i] >= 0) members[found.of[i]].push(i);
    // Lines inside each island: its central person is the one with the most.
    const inside = new Int32Array(n);
    for (const e of s.graph.edges) {
      const g = found.of[e.s];
      if (g >= 0 && g === found.of[e.t]) {
        inside[e.s]++;
        inside[e.t]++;
      }
    }
    this.islands = members.map((m) => {
      const top = m.filter((i) => nodes[i].tier === 0 && !nodes[i].is_self).sort((a, b) => nodes[a].rank - nodes[b].rank);
      // The map is about people: an island's people are named first when it opens.
      const people = top.filter((i) => nodes[i].kind === 'person');
      [...people, ...top.filter((i) => nodes[i].kind !== 'person')].forEach((i, k) => (this.islandRank[i] = k));
      return { name: islandName(nodes, top, inside), members: m, top, cx: 0, cy: 0, cz: 0, r: 60 };
    });
    const c = found.count;
    this.isx = new Float32Array(c);
    this.isy = new Float32Array(c);
    this.isr = new Float32Array(c);
    this.isd = new Float32Array(c);
    this.countIslands();
  }

  private passes(i: number) {
    const node = this.data!.graph.nodes[i];
    return !this.filter || node.is_self || this.filter.has(node.kind);
  }

  private countIslands() {
    this.islandKeys = []; // their name sizes follow these counts
    this.islandCount = new Int32Array(this.islands.length);
    this.islands.forEach((isl, g) => {
      let c = 0;
      for (const i of isl.members) if (this.passes(i)) c++;
      this.islandCount[g] = c;
    });
  }

  /** Show only pages of these kinds in full (empty or null: everything). */
  setFilter(kinds: readonly string[] | null) {
    const next = kinds && kinds.length ? new Set(kinds) : null;
    const same = (!next && !this.filter) || (!!next && !!this.filter && next.size === this.filter.size && [...next].every((k) => this.filter!.has(k)));
    if (same) return;
    this.filter = next;
    if (!this.data || !this.bubbles) return;
    this.countIslands();
    this.paint();
    this.tintLines();
    this.dirty = true;
  }

  /** An island's name style: its size against the biggest island (counting only what the filter shows). */
  private islandStyle(g: number): LabelStyleName {
    let max = 1;
    for (const c of this.islandCount) if (c > max) max = c;
    const f = this.islandCount[g] / max;
    return f >= 0.6 ? 'islandBig' : f >= 0.25 ? 'island' : 'islandSmall';
  }

  /** Island centres (from their main pages) and radii, after the pages moved. */
  private placeIslands() {
    const s = this.data!;
    for (const isl of this.islands) {
      const pts = isl.top.length ? isl.top : isl.members;
      let cx = 0;
      let cy = 0;
      let cz = 0;
      for (const i of pts) {
        cx += s.x[i];
        cy += s.y[i];
        cz += s.z[i];
      }
      cx /= pts.length;
      cy /= pts.length;
      cz /= pts.length;
      const d = isl.members.map((i) => Math.hypot(s.x[i] - cx, s.y[i] - cy, s.z[i] - cz)).sort((a, b) => a - b);
      isl.cx = cx;
      isl.cy = cy;
      isl.cz = cz;
      isl.r = Math.max(40, d[Math.floor(d.length * 0.85)] ?? 40);
    }
  }

  /** Bubble positions and sizes. */
  private place() {
    const s = this.data!;
    const { nodes } = s.graph;
    const geo = this.bubbles!.geometry;
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const rad = geo.getAttribute('aRadius') as THREE.BufferAttribute;
    const p = pos.array as Float32Array;
    const r = rad.array as Float32Array;
    for (let i = 0; i < nodes.length; i++) {
      p[i * 3] = s.x[i];
      p[i * 3 + 1] = s.y[i];
      p[i * 3 + 2] = s.z[i];
      r[i] = drawnRadius(nodes[i]) * (i === this.focus ? 1.35 : 1);
    }
    pos.needsUpdate = true;
    rad.needsUpdate = true;
    this.placeIslands();
  }

  /** Bubble colours: the focused page and its neighbours in full, the rest faded when focused. */
  private paint() {
    if (!this.data || !this.bubbles) return;
    const { nodes } = this.data.graph;
    const attr = this.bubbles.geometry.getAttribute('aColor') as THREE.BufferAttribute;
    const out = attr.array as Float32Array;
    const bg = srgb(this.colors.bg);
    const focused = this.focus >= 0;
    const cache = new Map<string, [number, number, number]>();
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      const hex = node.is_self ? this.colors.self : this.colors.kind(node.kind);
      let c = cache.get(hex);
      if (!c) {
        c = srgb(hex);
        cache.set(hex, c);
      }
      const dim = focused ? (i !== this.focus && !this.neighbours.has(i) ? DIM : 0) : this.passes(i) ? 0 : DIM;
      out[i * 3] = c[0] + (bg[0] - c[0]) * dim;
      out[i * 3 + 1] = c[1] + (bg[1] - c[1]) * dim;
      out[i * 3 + 2] = c[2] + (bg[2] - c[2]) * dim;
    }
    attr.needsUpdate = true;
    const fog = this.bubbleMat.uniforms.uFogColor.value as THREE.Vector3;
    fog.set(bg[0], bg[1], bg[2]);
    this.dirty = true;
  }

  /** The lines drawn (indexes into the graph's lines), and the graph they were picked from. */
  private lineList = new Int32Array(0);
  private lineGraph: MapScene['graph'] | null = null;

  /**
   * The map's lines where the pages are now. The strips are made again only when the lines
   * themselves change; when only the pages moved (a settling scene), the same buffers are
   * rewritten. Their colours are uniforms (`tintLines`).
   */
  private buildLines() {
    const s = this.data!;
    let remake = !this.lines;
    if (this.lineGraph !== s.graph) {
      const { edges, nodes } = s.graph;
      // Lines to You and the Assistant join almost everything: shown only when one of them is in focus.
      const hub = (i: number) => nodes[i].is_self || nodes[i].is_agent;
      const list: number[] = [];
      for (let k = 0; k < edges.length; k++) if (!hub(edges[k].s) && !hub(edges[k].t)) list.push(k);
      const prev = this.lineList;
      if (list.length !== prev.length || list.some((v, k) => v !== prev[k])) {
        this.lineList = Int32Array.from(list);
        remake = true;
      }
      this.lineGraph = s.graph;
    }
    if (remake) {
      if (this.lines) {
        this.scene3.remove(this.lines);
        this.lines.geometry.dispose();
      }
      this.lines = new THREE.Mesh(stripGeometry(this.lineList.length), this.lineMat);
      this.lines.frustumCulled = false;
      this.lines.renderOrder = 0; // under the bubbles
      this.scene3.add(this.lines);
    }
    fillStrips(this.lines!.geometry, this.lineList, s.graph.edges, s.x, s.y, s.z, true);
    this.buildFocusLines();
    this.tintLines();
  }

  /**
   * Line colours, mixed with the background beforehand (no blending): fainter while focused or
   * filtered. The focus lines are the accent colour.
   */
  private tintLines() {
    const bg = srgb(this.colors.bg);
    const line = srgb(this.colors.line);
    const strength = this.focus >= 0 || this.filter ? LINE_OPACITY_FOCUS : LINE_OPACITY;
    const u = this.lineMat.uniforms;
    (u.uBase.value as THREE.Vector3).set(bg[0], bg[1], bg[2]);
    (u.uTint.value as THREE.Vector3).set((line[0] - bg[0]) * strength, (line[1] - bg[1]) * strength, (line[2] - bg[2]) * strength);
    const accent = srgb(this.colors.accent);
    const f = this.focusLineMat.uniforms;
    (f.uBase.value as THREE.Vector3).set(accent[0], accent[1], accent[2]);
    (f.uTint.value as THREE.Vector3).set(0, 0, 0);
    this.dirty = true;
  }

  private buildFocusLines() {
    if (this.focusLines) {
      this.scene3.remove(this.focusLines);
      this.focusLines.geometry.dispose();
      this.focusLines = null;
    }
    const s = this.data;
    if (!s || this.focus < 0) return;
    const list = s.graph.adj[this.focus] ?? [];
    const geo = stripGeometry(list.length);
    fillStrips(geo, list, s.graph.edges, s.x, s.y, s.z, false);
    this.focusLines = new THREE.Mesh(geo, this.focusLineMat);
    this.focusLines.frustumCulled = false;
    this.focusLines.renderOrder = 1;
    this.scene3.add(this.focusLines);
  }

  setFocus(i: number) {
    if (i === this.focus) return;
    this.focus = i;
    this.neighbours = new Set();
    const s = this.data;
    if (s && i >= 0) {
      for (const ei of s.graph.adj[i]) {
        const e = s.graph.edges[ei];
        this.neighbours.add(e.s === i ? e.t : e.s);
      }
    }
    if (s && this.bubbles) {
      this.place();
      this.paint();
      this.buildFocusLines();
      this.tintLines(); // the map's lines are fainter while focused
    }
    this.dirty = true;
  }

  // ------------------------------------------------------------------ camera

  /**
   * The map's centre, and its spread across (rh) and up (rv): what a fit needs whatever the tilt.
   * Sorting every page is not cheap on a big map, so it is worked out once per scene; a fit or a
   * pinch is then only trigonometry.
   */
  private extentOf = { sceneNo: -1, cx: 0, cy: 0, cz: 0, rh: 60, rv: 30 };
  private extent() {
    if (this.extentOf.sceneNo === this.sceneNo) return this.extentOf;
    const s = this.data;
    const out = { sceneNo: this.sceneNo, cx: 0, cy: 0, cz: 0, rh: 60, rv: 30 };
    if (s && s.graph.nodes.length) {
      const nodes = s.graph.nodes;
      // Pages with no lines sit on an outer shell; the fit is about the connected map.
      const connected = nodes.some((n) => n.degree > 0);
      const b = boundsOf(s.x, s.y, s.z, (i) => nodes[i].r, connected ? (i) => nodes[i].degree > 0 : undefined);
      // The map is wide and flat: fit its width, and its depth as seen at the camera's tilt.
      const xs: number[] = [];
      const ys: number[] = [];
      for (let i = 0; i < nodes.length; i++) {
        if (nodes[i].degree === 0) continue;
        xs.push(Math.hypot(s.x[i] - b.cx, s.z[i] - b.cz));
        ys.push(Math.abs(s.y[i] - b.cy));
      }
      const p = (a: number[]) => (a.length ? a.sort((u, v) => u - v)[Math.floor(a.length * 0.96)] : 0);
      out.cx = b.cx;
      out.cy = b.cy;
      out.cz = b.cz;
      out.rh = Math.max(60, p(xs) + 20);
      out.rv = Math.max(30, p(ys) + 20);
    }
    this.extentOf = out;
    return out;
  }

  private clearHeight() {
    return Math.max(100, this.h - this.insets.top - this.insets.bottom);
  }

  /** The whole map in the clear area, at the default tilt unless `keepTilt`. */
  fitCamera(keepTilt = false): MapCamera {
    const b = this.extent();
    const { rh, rv } = b;
    const pitch = keepTilt ? this.cam.pitch : PITCH_DEFAULT;
    const halfH = rh * Math.abs(Math.sin(pitch)) + rv * Math.cos(pitch);
    const vt = Math.tan(((FOV / 2) * Math.PI) / 180);
    const clearH = this.clearHeight();
    const byWidth = rh / (vt * (this.w / this.h));
    const byHeight = halfH / (vt * (clearH / this.h));
    // The near edge comes closer than the centre: step back by part of the depth.
    const dist = Math.max(byWidth, byHeight) * 1.08 + rh * Math.cos(pitch) * 0.35;
    return { tx: b.cx, ty: b.cy, tz: b.cz, dist, yaw: this.cam.yaw, pitch };
  }

  /** Distance at which the whole map fits, remembered per scene and size (asked every frame). */
  private readonly fitCache = { sceneNo: -1, w: 0, h: 0, top: 0, bottom: 0, dist: 1 };
  /** Counts scenes handed over (positions may change with each). */
  private sceneNo = 0;
  private fitDist() {
    const c = this.fitCache;
    if (c.sceneNo !== this.sceneNo || c.w !== this.w || c.h !== this.h || c.top !== this.insets.top || c.bottom !== this.insets.bottom) {
      c.sceneNo = this.sceneNo;
      c.w = this.w;
      c.h = this.h;
      c.top = this.insets.top;
      c.bottom = this.insets.bottom;
      c.dist = this.fitCamera().dist;
    }
    return c.dist;
  }

  private maxDist() {
    return this.fitCamera(true).dist * 2.5;
  }

  setCamera(c: MapCamera) {
    this.cam = { ...c, pitch: clamp(c.pitch, PITCH_MIN, PITCH_MAX), dist: Math.max(DIST_MIN, c.dist) };
    this.fly = null;
    this.dirty = true;
  }

  flyTo(to: MapCamera, reduceMotion: boolean) {
    this.vel = { yaw: 0, pitch: 0 };
    if (reduceMotion) {
      this.setCamera(to);
      this.movedAt = now();
      return;
    }
    this.fly = { from: { ...this.cam }, to, start: now(), ms: FLY_MS };
    this.dirty = true;
  }

  /** A camera that shows page `i` close up, with room for its neighbours. */
  cameraFor(i: number): MapCamera | null {
    const s = this.data;
    if (!s || i < 0 || i >= s.graph.nodes.length) return null;
    let reach = s.graph.nodes[i].r * 6;
    for (const ei of s.graph.adj[i]) {
      const e = s.graph.edges[ei];
      const o = e.s === i ? e.t : e.s;
      const d = Math.hypot(s.x[o] - s.x[i], s.y[o] - s.y[i], s.z[o] - s.z[i]);
      reach = Math.max(reach, Math.min(d, 260));
    }
    const dist = clamp(fitDistance(reach, this.w / this.clearHeight()) * 0.9, DIST_MIN * 2, 900);
    return { tx: s.x[i], ty: s.y[i], tz: s.z[i], dist, yaw: this.cam.yaw, pitch: this.cam.pitch };
  }

  touch() {
    this.touched = true;
    this.fly = null;
    this.vel = { yaw: 0, pitch: 0 };
  }

  rotate(dxPt: number, dyPt: number) {
    this.cam.yaw -= dxPt * TURN_PER_PT;
    this.cam.pitch = clamp(this.cam.pitch + dyPt * TURN_PER_PT, PITCH_MIN, PITCH_MAX);
    this.moved();
  }

  /** World units per point at the target's distance. */
  private unitsPerPt(dist = this.cam.dist) {
    return (2 * dist * Math.tan(((FOV / 2) * Math.PI) / 180)) / this.h;
  }

  pan(dxPt: number, dyPt: number) {
    const s = this.unitsPerPt();
    const { right, up } = screenAxes(this.cam);
    this.cam.tx -= (right[0] * dxPt - up[0] * dyPt) * s;
    this.cam.ty -= (right[1] * dxPt - up[1] * dyPt) * s;
    this.cam.tz -= (right[2] * dxPt - up[2] * dyPt) * s;
    this.moved();
  }

  /** Zoom to `dist`, keeping the point under (fx, fy) (points) where it is. */
  zoomTo(dist: number, fxPt: number, fyPt: number) {
    const next = clamp(dist, DIST_MIN, this.maxDist());
    const s0 = this.unitsPerPt();
    const s1 = this.unitsPerPt(next);
    const dx = fxPt - this.w / 2;
    const dy = fyPt - (this.insets.top + this.clearHeight() / 2);
    const { right, up } = screenAxes(this.cam);
    const k = s0 - s1;
    this.cam.tx += (right[0] * dx - up[0] * dy) * k;
    this.cam.ty += (right[1] * dx - up[1] * dy) * k;
    this.cam.tz += (right[2] * dx - up[2] * dy) * k;
    this.cam.dist = next;
    this.moved();
  }

  /** Let go of a turn with this speed (points per second): it slows down by itself. */
  fling(vxPt: number, vyPt: number) {
    this.vel = { yaw: -vxPt * TURN_PER_PT, pitch: vyPt * TURN_PER_PT };
    this.dirty = true;
  }

  private moved() {
    this.movedAt = now();
    this.dirty = true;
  }

  /** Make every GPU object again (buffers, names) for the current scene. */
  rebuild() {
    this.clearLabels();
    if (this.data && this.bubbles && this.lines) {
      // Only the GPU side is lost: new buffers from the arrays already filled (islands, places,
      // colours and lines are all still right).
      this.bubbles.geometry = freshGeometry(this.bubbles.geometry);
      this.lines.geometry = freshGeometry(this.lines.geometry);
      if (this.focusLines) this.focusLines.geometry = freshGeometry(this.focusLines.geometry);
    } else if (this.data) this.build();
    this.dirty = true;
  }

  /** Draw every frame for `ms`, whatever changed. */
  keepDrawing(ms: number) {
    this.drawUntil = Math.max(this.drawUntil, now() + ms);
    this.dirty = true;
  }

  isMoving() {
    return !!this.fly || Math.abs(this.vel.yaw) > 0.002 || Math.abs(this.vel.pitch) > 0.002;
  }

  /** Is there anything to draw on the next frame? False at rest: the frame loop may stop. */
  wantsFrame(t = now()) {
    const spinning = !this.touched && !this.lightMotion && !!this.data && this.data.graph.nodes.length > 1;
    return this.needsDraw || t < this.drawUntil || this.isMoving() || spinning;
  }

  // ------------------------------------------------------------------ frame

  /** Draw if anything changed. Returns true while more frames are wanted (motion or fades). */
  frame(t = now()): boolean {
    const dt = this.lastFrame ? Math.min(0.05, (t - this.lastFrame) / 1000) : 0.016;
    this.lastFrame = t;
    let busy = false;

    if (this.fly) {
      const p = Math.min(1, (t - this.fly.start) / this.fly.ms);
      this.cam = lerpCamera(this.fly.from, this.fly.to, easeInOut(p));
      if (p >= 1) this.fly = null;
      this.moved();
      busy = true;
    } else if (Math.abs(this.vel.yaw) > 0.002 || Math.abs(this.vel.pitch) > 0.002) {
      this.cam.yaw += this.vel.yaw * dt;
      this.cam.pitch = clamp(this.cam.pitch + this.vel.pitch * dt, PITCH_MIN, PITCH_MAX);
      const f = Math.exp(-DECAY * dt);
      this.vel.yaw *= f;
      this.vel.pitch *= f;
      this.moved();
      busy = true;
    } else if (!this.touched && !this.lightMotion && this.data && this.data.graph.nodes.length > 1) {
      this.cam.yaw += SPIN * dt;
      this.dirty = true;
      busy = true;
    }

    if (t < this.drawUntil) this.dirty = true;
    if (!this.dirty && !busy) return false;
    this.dirty = false;
    this.frameNo++;

    this.syncCamera();
    this.project();
    const fading = this.updateLabels(dt);
    if (this.lightMotion) {
      const still = !busy && t - this.movedAt > LIGHT_REST_MS;
      if (this.lines) this.lines.visible = still;
      if (!still) this.dirty = true; // draw again once it rests, with the lines
    }
    this.renderer.render(this.scene3, this.camera3);
    if (fading) this.dirty = true; // names still fading in or out: draw the next frame too
    return busy || fading;
  }

  /** Camera and fog from the orbit state: pages far behind fade into the background. */
  private syncCamera() {
    const [ex, ey, ez] = eyeOf(this.cam);
    this.camera3.position.set(ex, ey, ez);
    this.camera3.up.set(0, 1, 0);
    this.camera3.lookAt(this.cam.tx, this.cam.ty, this.cam.tz);
    this.camera3.near = Math.max(1, this.cam.dist * 0.02);
    this.camera3.far = this.cam.dist * 6 + 4000;
    this.camera3.updateProjectionMatrix();
    this.camera3.updateMatrixWorld();
    const fog = this.scene3.fog as THREE.Fog;
    fog.near = this.cam.dist * 0.6;
    fog.far = this.cam.dist * 1.9 + 150;
    const u = this.bubbleMat.uniforms;
    u.uFogNear.value = fog.near;
    u.uFogFar.value = fog.far;
    // Pixels per world unit at distance 1: a bubble of radius r at depth d is r * uScale / d pixels.
    u.uScale.value = this.camera3.projectionMatrix.elements[5] * ((this.h * this.pr) / 2);
    for (const m of [this.lineMat, this.focusLineMat]) {
      m.uniforms.uFogNear.value = fog.near;
      m.uniforms.uFogFar.value = fog.far;
      (m.uniforms.uFogColor.value as THREE.Vector3).copy(this.bubbleMat.uniforms.uFogColor.value as THREE.Vector3);
      (m.uniforms.uRes.value as THREE.Vector2).set(this.w * this.pr, this.h * this.pr);
      m.uniforms.uPr.value = this.pr;
    }
  }

  /** Every page's place on screen (points), its radius there, and its depth. */
  private project() {
    const s = this.data;
    if (!s) return;
    const vp = this.viewProj.multiplyMatrices(this.camera3.projectionMatrix, this.camera3.matrixWorldInverse);
    const e = vp.elements;
    const f = this.camera3.projectionMatrix.elements[5] * (this.h / 2);
    const n = s.graph.nodes.length;
    const nodes = s.graph.nodes;
    for (let i = 0; i < n; i++) {
      const x = s.x[i];
      const y = s.y[i];
      const z = s.z[i];
      const w = e[3] * x + e[7] * y + e[11] * z + e[15];
      if (w <= 0.5) {
        this.sd[i] = -1;
        continue;
      }
      const cx = (e[0] * x + e[4] * y + e[8] * z + e[12]) / w;
      const cy = (e[1] * x + e[5] * y + e[9] * z + e[13]) / w;
      this.sx[i] = ((cx + 1) / 2) * this.w;
      this.sy[i] = ((1 - cy) / 2) * this.h;
      this.sr[i] = (drawnRadius(nodes[i]) * (i === this.focus ? 1.35 : 1) * f) / w;
      this.sd[i] = w;
    }
    for (let g = 0; g < this.islands.length; g++) {
      const isl = this.islands[g];
      const w = e[3] * isl.cx + e[7] * isl.cy + e[11] * isl.cz + e[15];
      if (w <= 0.5) {
        this.isd[g] = -1;
        continue;
      }
      this.isx[g] = (((e[0] * isl.cx + e[4] * isl.cy + e[8] * isl.cz + e[12]) / w + 1) / 2) * this.w;
      this.isy[g] = ((1 - (e[1] * isl.cx + e[5] * isl.cy + e[9] * isl.cz + e[13]) / w) / 2) * this.h;
      this.isr[g] = (isl.r * f) / w;
      this.isd[g] = w;
    }
  }

  /** Is island `g` close enough that its pages are named instead of it? */
  private isOpen(g: number) {
    return this.isd[g] < 0 || this.isr[g] >= ISLAND_OPEN_PT;
  }

  /** A camera that shows island `g` filling the screen, so its pages' names come out. */
  cameraForIsland(g: number): MapCamera | null {
    const isl = this.islands[g];
    if (!isl) return null;
    const dist = clamp(fitDistance(isl.r * 1.6, this.w / this.clearHeight()), DIST_MIN * 3, this.maxDist());
    return { tx: isl.cx, ty: isl.cy, tz: isl.cz, dist, yaw: this.cam.yaw, pitch: this.cam.pitch };
  }

  // ------------------------------------------------------------------ names

  private styleOf(i: number): LabelStyleName {
    const node = this.data!.graph.nodes[i];
    if (i === this.focus) return 'focus';
    if (node.is_self) return 'self';
    return node.tier === 0 ? 'main' : 'small';
  }

  private texFor(text: string, key: string, style: LabelStyleName, budget: { left: number }): LabelTex | null {
    const hit = this.labelTex.get(key);
    if (hit) {
      hit.used = this.frameNo;
      return hit;
    }
    if (!this.fonts || budget.left <= 0 || this.unnamed.has(key)) return null;
    budget.left--;
    const px = rasterLabel(text, {
      font: this.fonts[style],
      color: style === 'small' || style === 'island' || style === 'islandSmall' ? this.colors.muted : this.colors.text,
      halo: this.colors.bg,
    });
    if (!px) {
      this.unnamed.add(key);
      return null;
    }
    const tex = new THREE.DataTexture(px.data, px.w, px.h, THREE.RGBAFormat);
    tex.flipY = false;
    tex.premultiplyAlpha = false;
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.colorSpace = THREE.NoColorSpace; // shown as drawn: the shader writes these bytes straight out
    tex.needsUpdate = true;
    const out = { tex, w: px.w, h: px.h, used: this.frameNo };
    this.labelTex.set(key, out);
    if (this.labelTex.size > LABEL_CACHE) this.evictLabels();
    return out;
  }

  private evictLabels() {
    const inUse = new Set(this.slots.map((s) => s.key));
    const old = [...this.labelTex.entries()].filter(([k]) => !inUse.has(k)).sort((a, b) => a[1].used - b[1].used);
    for (const [k, v] of old.slice(0, old.length - LABEL_CACHE / 2)) {
      v.tex.dispose();
      this.labelTex.delete(k);
    }
  }

  private clearLabels() {
    for (const s of this.slots) {
      this.scene3.remove(s.mesh);
      s.mesh.material.dispose();
    }
    this.slots.length = 0;
    for (const v of this.labelTex.values()) v.tex.dispose();
    this.labelTex.clear();
  }

  private newSlot(): Slot {
    const mat = new THREE.ShaderMaterial({
      vertexShader: LABEL_VERT,
      fragmentShader: LABEL_FRAG,
      uniforms: {
        uMap: { value: null },
        uCenter: { value: new THREE.Vector3() },
        uSize: { value: new THREE.Vector2(1, 1) },
        uOffset: { value: 0 },
        uRes: { value: new THREE.Vector2(1, 1) },
        uAlpha: { value: 0 },
        uPop: { value: 1 },
      },
      transparent: true,
      depthWrite: false,
      depthTest: false, // a name is always readable, even with bubbles in front of its page
    });
    const mesh = new THREE.Mesh(this.labelGeo, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 10;
    this.scene3.add(mesh);
    return { mesh, node: -1, key: '', alpha: 0, want: false };
  }

  // Kept between frames so choosing names allocates nothing per frame (it runs every frame in motion).
  /** Candidates (a page index, or -1 - island), their scores, and their order (best first). */
  private candK = new Int32Array(64);
  private candS = new Float64Array(64);
  private candOrder = new Int32Array(64);
  private readonly byScore = (a: number, b: number) => this.candS[b] - this.candS[a] || a - b;
  private readonly placed: number[] = [];
  /** The chosen names, one per name key (the last chosen wins, as with a Map), in first-chosen order. */
  private readonly wantKeys: string[] = [];
  private readonly wantK: number[] = [];
  private readonly wantTaken: boolean[] = [];
  private readonly budget = { left: 0 };
  private readonly res = new THREE.Vector2(1, 1);

  private addCand(m: number, k: number, sc: number) {
    if (m >= this.candK.length) {
      const grow = this.candK.length * 2;
      const k2 = new Int32Array(grow);
      k2.set(this.candK);
      const s2 = new Float64Array(grow);
      s2.set(this.candS);
      this.candK = k2;
      this.candS = s2;
      this.candOrder = new Int32Array(grow);
    }
    this.candK[m] = k;
    this.candS[m] = sc;
  }

  private onScreen(x: number, y: number) {
    return x >= -40 && x <= this.w + 40 && y >= this.insets.top - 10 && y <= this.h - this.insets.bottom + 10;
  }

  /**
   * Choose the names to show, give them textures, fade and pop them in and out. True while
   * fading. Far away: island names; closer: an island's pages, best connected first; up close:
   * every page big enough on screen, small things included.
   */
  private updateLabels(dt: number): boolean {
    const s = this.data;
    if (!s) return false;
    const nodes = s.graph.nodes;
    const n = nodes.length;

    // Candidates (a page index, or -1 - island) and their scores; the best are placed first.
    let m = 0;
    if (this.focus < 0) {
      for (let g = 0; g < this.islands.length; g++) {
        if (this.isd[g] < 0 || this.isOpen(g) || !this.islands[g].name || !this.islandCount[g]) continue;
        if (!this.onScreen(this.isx[g], this.isy[g])) continue;
        this.addCand(m++, -1 - g, 5e6 + this.islandCount[g]);
      }
    }
    for (let i = 0; i < n; i++) {
      if (this.sd[i] < 0) continue;
      if (!this.onScreen(this.sx[i], this.sy[i])) continue;
      const r = this.sr[i];
      const node = nodes[i];
      if (i === this.focus) this.addCand(m++, i, 1e9);
      else if (this.neighbours.has(i)) this.addCand(m++, i, 1e8 + r);
      else if (node.is_self) this.addCand(m++, i, 1e7);
      else {
        if (this.focus >= 0) continue; // while focused, only the focus and its neighbours are named
        if (!this.passes(i)) continue; // filtered out: not named
        const g = this.islandOf[i] ?? -1;
        const big = r >= (node.tier === 0 ? NAME_MIN_MAIN : NAME_MIN_SMALL);
        let landmark: boolean;
        if (g >= 0) {
          // A closed island shows only its own name; an open one its best pages, then the rest as they grow.
          if (!this.isOpen(g)) continue;
          landmark = this.islandRank[i] >= 0 && this.islandRank[i] < ISLAND_LANDMARKS;
        } else landmark = node.tier === 0 && node.rank < LANDMARKS;
        if (!landmark && !big) continue;
        this.addCand(m++, i, r * (node.tier === 0 ? 2.5 : 1) + node.degree * 0.02 + (landmark ? 50 - Math.min(node.rank, 40) : 0));
      }
    }
    // Best first; equal scores keep the order they were found in.
    const order = this.candOrder.subarray(0, m);
    for (let c = 0; c < m; c++) order[c] = c;
    order.sort(this.byScore);

    // Place names greedily (pages: below their bubble; islands: centred); skip any that would overlap.
    const placed = this.placed;
    placed.length = 0;
    const rects = this.nameRects;
    rects.length = 0;
    const budget = this.budget;
    budget.left = RASTER_PER_FRAME;
    // 10 island names with the whole map in view, more (up to 20) as you zoom in to twice as close.
    const zoomIn = clamp(this.fitDist() / this.cam.dist - 1, 0, 1);
    const islandCap = Math.round(ISLAND_NAMES + (ISLAND_NAMES_MAX - ISLAND_NAMES) * zoomIn);
    let islandsNamed = 0;
    let wantMore = false;
    for (let c = 0; c < m && placed.length < MAX_LABELS; c++) {
      if (c > 400) break;
      const k = this.candK[order[c]];
      if (k < 0 && islandsNamed >= islandCap) continue;
      const tex = this.texOf(k, budget);
      if (!tex) {
        // Out of this frame's drawing budget: come back next frame. (A name that failed to draw is skipped.)
        if (this.fonts && budget.left <= 0) wantMore = true;
        continue;
      }
      const wPt = tex.w / this.pr;
      const hPt = tex.h / this.pr;
      let x0: number;
      let y0: number;
      if (k >= 0) {
        x0 = this.sx[k] - wPt / 2;
        y0 = this.sy[k] + this.sr[k] - 2;
      } else {
        x0 = this.isx[-1 - k] - wPt / 2;
        y0 = this.isy[-1 - k] - hPt / 2;
      }
      let clash = false;
      for (let q = 0; q < rects.length; q += 5) {
        if (x0 < rects[q + 2] && x0 + wPt > rects[q] && y0 < rects[q + 3] && y0 + hPt > rects[q + 1]) {
          clash = true;
          break;
        }
      }
      if (clash) continue;
      rects.push(x0, y0, x0 + wPt, y0 + hPt, k);
      placed.push(k);
      if (k < 0) islandsNamed++;
    }

    // Match the chosen names to slots: keep a slot showing the same name, fade the rest out.
    const wantKeys = this.wantKeys;
    const wantK = this.wantK;
    const taken = this.wantTaken;
    wantKeys.length = 0;
    wantK.length = 0;
    taken.length = 0;
    for (const k of placed) {
      const key = this.keyOf(k);
      const at = wantKeys.indexOf(key);
      if (at >= 0) wantK[at] = k;
      else {
        wantKeys.push(key);
        wantK.push(k);
        taken.push(false);
      }
    }
    for (const slot of this.slots) {
      let at = -1;
      for (let w = 0; w < wantKeys.length; w++) {
        if (!taken[w] && wantKeys[w] === slot.key) {
          at = w;
          break;
        }
      }
      slot.want = at >= 0;
      if (at >= 0) {
        slot.node = wantK[at];
        taken[at] = true;
      }
    }
    for (let w = 0; w < wantKeys.length; w++) {
      if (taken[w]) continue;
      let slot: Slot | undefined;
      for (const sl of this.slots) {
        if (!sl.want && sl.alpha <= 0.001) {
          slot = sl;
          break;
        }
      }
      if (!slot) {
        slot = this.newSlot();
        this.slots.push(slot);
      }
      slot.key = wantKeys[w];
      slot.node = wantK[w];
      slot.want = true;
      slot.alpha = 0;
    }

    let fading = false;
    const step = dt / (FADE_MS / 1000);
    const res = this.res.set(this.w * this.pr, this.h * this.pr);
    for (const slot of this.slots) {
      slot.alpha = clamp(slot.alpha + (slot.want ? step : -step), 0, 1);
      if (slot.alpha > 0 && slot.alpha < 1) fading = true;
      const tex = slot.key ? this.labelTex.get(slot.key) : undefined;
      const k = slot.node;
      const there = k >= 0 ? k < n && this.sd[k] > 0 : -1 - k < this.islands.length && this.isd[-1 - k] > 0;
      const visible = slot.alpha > 0.001 && !!tex && there;
      slot.mesh.visible = visible;
      if (!visible || !tex) continue;
      tex.used = this.frameNo;
      const u = slot.mesh.material.uniforms;
      u.uMap.value = tex.tex;
      if (k >= 0) {
        (u.uCenter.value as THREE.Vector3).set(s.x[k], s.y[k], s.z[k]);
        u.uOffset.value = (this.sr[k] - 2) * this.pr;
      } else {
        const isl = this.islands[-1 - k];
        (u.uCenter.value as THREE.Vector3).set(isl.cx, isl.cy, isl.cz);
        u.uOffset.value = -tex.h / 2;
      }
      (u.uSize.value as THREE.Vector2).set(tex.w, tex.h);
      (u.uRes.value as THREE.Vector2).copy(res);
      u.uAlpha.value = slot.alpha;
      // Coming in: grow from 70% with a small overshoot. Going out: shrink a little.
      u.uPop.value = slot.want ? 0.7 + 0.3 * easeOutBack(slot.alpha) : 0.9 + 0.1 * slot.alpha;
    }
    if (wantMore) this.dirty = true;
    return fading || wantMore;
  }

  /** Name keys, made once (not every frame): pages' without focus, per scene; islands', per count. */
  private pageKeys: (string | undefined)[] = [];
  private islandKeys: (string | undefined)[] = [];

  private keyOf(k: number) {
    if (k >= 0) {
      if (k === this.focus) return `${this.data!.graph.nodes[k].id}|${this.styleOf(k)}`;
      return (this.pageKeys[k] ??= `${this.data!.graph.nodes[k].id}|${this.styleOf(k)}`);
    }
    const g = -1 - k;
    return (this.islandKeys[g] ??= `island:${this.islands[g].name}|${this.islandStyle(g)}`);
  }

  private texOf(k: number, budget: { left: number }) {
    if (k >= 0) return this.texFor(this.data!.graph.nodes[k].label, this.keyOf(k), this.styleOf(k), budget);
    return this.texFor(this.islands[-1 - k].name, this.keyOf(k), this.islandStyle(-1 - k), budget);
  }

  // ------------------------------------------------------------------ taps

  /** The page under (x, y) in points: the nearest one in front whose bubble (plus a margin) is there. */
  /** What is under (x, y) in points: a name first (islands, then pages), else the nearest bubble in front. */
  hit(xPt: number, yPt: number): MapHit {
    const s = this.data;
    if (!s) return null;
    const r = this.nameRects;
    const pad = 4;
    for (const islands of [true, false]) {
      for (let q = 0; q < r.length; q += 5) {
        const k = r[q + 4];
        if (k < 0 !== islands) continue;
        if (xPt >= r[q] - pad && xPt <= r[q + 2] + pad && yPt >= r[q + 1] - pad && yPt <= r[q + 3] + pad) {
          return k >= 0 ? { node: k } : { island: -1 - k };
        }
      }
    }
    const i = this.hitBubble(xPt, yPt);
    return i >= 0 ? { node: i } : null;
  }

  private hitBubble(xPt: number, yPt: number): number {
    const s = this.data!;
    // Where everything is right now, not as of the last frame drawn.
    this.syncCamera();
    this.project();
    let best = -1;
    let bestDepth = Infinity;
    let bestGap = Infinity;
    for (let i = 0; i < s.graph.nodes.length; i++) {
      if (this.sd[i] < 0) continue;
      const d = Math.hypot(this.sx[i] - xPt, this.sy[i] - yPt);
      const r = this.sr[i];
      const reach = Math.max(r, 7) + 8;
      if (d > reach) continue;
      const inside = d <= Math.max(r, 7);
      if (inside) {
        if (bestGap > 0 || this.sd[i] < bestDepth) {
          best = i;
          bestDepth = this.sd[i];
          bestGap = 0;
        }
      } else if (bestGap > 0 && d - r < bestGap) {
        best = i;
        bestGap = d - r;
        bestDepth = this.sd[i];
      }
    }
    return best;
  }

  dispose() {
    this.clearLabels();
    this.bubbles?.geometry.dispose();
    this.lines?.geometry.dispose();
    this.focusLines?.geometry.dispose();

    this.labelGeo.dispose();
    this.bubbleMat.dispose();
    this.lineMat.dispose();
    this.focusLineMat.dispose();
    this.renderer.dispose();
  }
}

/** A colour as sRGB numbers 0..1, written straight out by the bubble shader. */
function srgb(hex: string): [number, number, number] {
  const c = new THREE.Color(hex);
  const out = { r: 0, g: 0, b: 0 };
  c.getRGB(out, THREE.SRGBColorSpace);
  return [out.r, out.g, out.b];
}

/** Bubbles are drawn a little smaller than the room the layout keeps for them: space reads as depth. */
function drawnRadius(n: { r: number; tier: number; is_self: boolean; kind: string }) {
  if (n.is_self) return n.r * 0.8;
  if (n.tier !== 0) return n.r * 0.5;
  // People are the biggest bubbles; companies and ideas a little smaller.
  return n.r * (n.kind === 'person' ? 0.62 : 0.5);
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

const easeOutBack = (t: number) => 1 + 2.2 * Math.pow(t - 1, 3) + 1.2 * Math.pow(t - 1, 2);

/**
 * An island is named after its central person: the one with the most lines inside it (ties: the
 * better connected overall). Without people, its best connected page.
 */
function islandName(nodes: MapScene['graph']['nodes'], top: number[], inside: Int32Array): string {
  if (!top.length) return '';
  const people = top.filter((i) => nodes[i].kind === 'person');
  const pool = people.length ? people : top;
  let best = pool[0];
  for (const i of pool) if (inside[i] > inside[best] || (inside[i] === inside[best] && nodes[i].rank < nodes[best].rank)) best = i;
  return nodes[best].label;
}
