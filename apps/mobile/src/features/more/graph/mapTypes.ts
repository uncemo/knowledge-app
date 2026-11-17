/**
 * The contract between the map SCREEN (app/(tabs)/map.tsx, data, layout, cache, search) and the
 * map RENDERER (MapCanvas + gl/*: three.js drawing in 3D, orbit camera, gestures, names, taps).
 * See docs/app/MAP.md. Both sides build against this file; change it only together.
 *
 * Rules for this file: plain TypeScript only. It must not import three, Skia, Reanimated or d3, so the
 * screen side (and web static rendering) never pulls the renderer's native modules in.
 */
import type { OpinionHolder } from '@/src/api/types';

// ---------------------------------------------------------------------------------------------
// World units. The map is a 3D space in "world units"; a bubble's radius is a few units and a
// line between two main pages about LINK_MAIN long.
// ---------------------------------------------------------------------------------------------

/** Ideal line length between two main pages, in world units. */
export const LINK_MAIN = 90;
/** Distance from a page to the first ring of small things that hang only on it. */
export const LEAF_RING = 30;
/** Extra distance for each further ring of small things. */
export const LEAF_RING_STEP = 16;

/**
 * Level-of-detail tier. 0 = always drawn (the owner's page and main pages: person, company, idea).
 * 1 = detail, drawn only when zoomed in (talks, events, photos, PDFs, opinions, places, the
 * assistant, any other kind). Days are never part of the map.
 */
export type MapTier = 0 | 1;

/** One page on the map. Index-aligned with positions; `index` in MapGraph maps id -> position. */
export type MapNode = {
  id: string;
  /** Full name as the server sends it (dates not yet rewritten). */
  name: string;
  /** The short name drawn on the map: displayName, the assistant always "Assistant", cut at 22 chars with "…". The owner's page is "You". */
  label: string;
  /** Server type ("person", "talk", "board-game"...). */
  type: string;
  /** Key for theme.kind(): `type`, or "agent" for the assistant's page. */
  kind: string;
  main: boolean;
  is_self: boolean;
  is_agent: boolean;
  /** Opinions: whose it is. */
  holder: OpinionHolder | null;
  /** Its tags, as the server sends them ("friends/school"). */
  tags: readonly string[];
  /** Lines on this map (days left out). */
  degree: number;
  tier: MapTier;
  /** Bubble radius in world units (nodeRadius). The renderer may draw it bigger when zoomed out. */
  r: number;
  /**
   * Label priority, 0 = first. Order: the owner's page, then main pages by degree (desc), then
   * the rest by degree (desc); ties by name. Unique per node (0..n-1).
   */
  rank: number;
};

/** One current line between two pages on the map. `s`/`t` are node indexes. */
export type MapEdge = {
  id: string;
  s: number;
  t: number;
  relation: string;
  /** max(tier of s, tier of t): a line is drawn only when both ends are. */
  tier: MapTier;
};

/** Everything to draw, by index. Built by the screen; never mutated after it is handed over. */
export type MapGraph = {
  nodes: MapNode[];
  edges: MapEdge[];
  /** id -> node index. */
  index: ReadonlyMap<string, number>;
  /** Edge indexes per node (adjacency), index-aligned with `nodes`. */
  adj: readonly (readonly number[])[];
  /** Index of the owner's page, or -1. */
  selfIndex: number;
  /** Changes whenever the set of nodes or edges changes. */
  signature: string;
};

/**
 * A graph plus where each page sits, in world units. `x[i]`, `y[i]`, `z[i]` belong to `graph.nodes[i]`.
 * A new MapScene object means "redraw"; the renderer compares by identity.
 */
export type MapScene = {
  graph: MapGraph;
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  /**
   * True while the very first layout is still running (positions keep improving and a new scene
   * arrives every few hundred ms). The renderer keeps the camera fitted to the whole map while
   * settling, until the owner touches the map.
   */
  settling: boolean;
  /** Node indexes that are new since the previous scene (fade in, 220 ms). Empty when unknown. */
  fresh: ReadonlySet<number>;
};

/**
 * The orbit camera: it looks at the target point (tx, ty, tz) from `dist` units away, turned
 * `yaw` radians around the vertical and tilted `pitch` radians up or down.
 */
export type MapCamera = { tx: number; ty: number; tz: number; dist: number; yaw: number; pitch: number };

/**
 * A one-off camera move asked for by the screen. The renderer acts once per new `nonce`.
 * - fly: glide to the page and show it at a zoom where its bubble and name are visible.
 * - fit: the whole map in the clear area.
 */
export type CameraRequest = { kind: 'fly'; id: string; nonce: number } | { kind: 'fit'; nonce: number };

/** Screen-space areas covered by the screen's own overlays (search bar, peek card), in points. */
export type MapInsets = { top: number; bottom: number };

export type MapCanvasProps = {
  scene: MapScene;
  /** The focused page (highlighted with its neighbours, rest dimmed), or null. */
  focusId: string | null;
  /** Kinds shown in full (the colour key's filter); the rest dimmed and unnamed. Empty: all. */
  filterKinds: readonly string[];
  /** A bubble was tapped (its id), or empty space (null). Called on the JS thread. */
  onTapNode: (id: string | null) => void;
  /** Latest camera request from the screen, or null. */
  camera: CameraRequest | null;
  /** Where to start the first time a scene is shown. Null/undefined: fit the whole map. */
  initialCamera?: MapCamera | null;
  /** The camera came to rest (after a gesture or a glide), at most once per 500 ms. */
  onCameraIdle?: (camera: MapCamera) => void;
  insets: MapInsets;
  /** Jump instead of glide; fades only. */
  reduceMotion: boolean;
  /** VoiceOver label for the whole canvas, e.g. "Map of 2,143 pages. Use Find a page to go to one." */
  accessibilityLabel: string;
};

// ---------------------------------------------------------------------------------------------
// Shared pure helpers (both sides use them, so they live here).
// ---------------------------------------------------------------------------------------------

const MAIN = new Set(['person', 'company', 'idea']);

/** Tier 0: the owner's page and main pages. Everything else is detail. */
export function tierOf(n: { type: string; is_self: boolean; is_agent: boolean }): MapTier {
  if (n.is_self) return 0;
  if (n.is_agent) return 1;
  return MAIN.has(n.type) ? 0 : 1;
}

/**
 * Bubble radius in world units: main pages clearly bigger and growing a little with lines, the
 * owner's page never small, small things small.
 */
export function nodeRadius(n: { tier: MapTier; is_self: boolean; is_agent: boolean }, degree: number): number {
  if (n.is_self) return Math.max(16, 11 + Math.min(degree, 16) * 0.5);
  if (n.tier === 0) return 9 + Math.min(degree, 16) * 0.5;
  if (n.is_agent) return 8;
  return 5 + Math.min(degree, 6) * 0.3;
}
