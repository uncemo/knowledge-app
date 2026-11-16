import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from 'd3-force';
import type { GraphEdge, GraphNode, GraphOut } from '@/src/api';
import { isDay } from '@/src/lib';

/** DESIGN.md 4.9: up to 300 shown; past that the best-connected 300. */
export const MAP_CAP = 300;
const MAX_TICKS = 300;
const TICKS_PER_CHUNK = 10;
/** Fewer ticks when most nodes already have a position from before. */
const WARM_TICKS = 90;

export type MapNode = {
  id: string;
  name: string;
  type: string;
  main: boolean;
  is_self: boolean;
  is_agent: boolean;
  /** Opinions: whose it is. */
  holder: 'self' | 'agent' | null;
  /** Visible lines (days left out). */
  degree: number;
  r: number;
};

export type MapEdge = { id: string; s: number; t: number; relation: string };

/** What the canvas draws: nodes and edges by index, before positions. */
export type MapData = {
  nodes: MapNode[];
  edges: MapEdge[];
  /** Pages that matched, days left out (before the cap). */
  total: number;
  /** The server cut the list at its limit ("more than 5,000"). */
  serverCut: boolean;
  capped: boolean;
  /** Changes when the drawn set changes; used to reuse a layout. */
  signature: string;
};

export type Positions = { x: Float32Array; y: Float32Array };

/**
 * Bubble size: main objects (people, companies, ideas) clearly bigger, and both grow a little with
 * how connected they are. The owner's own page is never small.
 */
export function nodeRadius(node: { main: boolean; is_self: boolean; is_agent: boolean }, degree: number): number {
  if (node.is_self) return Math.max(17, 12 + Math.min(degree, 12) * 0.6);
  if (node.main) return 11 + Math.min(degree, 12) * 0.6;
  if (node.is_agent) return 9;
  return 6.5 + Math.min(degree, 6) * 0.35;
}

/**
 * Days and their lines go first (rule 10). Then, over the cap, keep the nodes with the most
 * lines (main objects first on ties) and the lines between them. O(n log n), no layout work.
 */
export function prepareMap(out: GraphOut, serverLimit: number): MapData {
  const all = out.nodes.filter((n) => !isDay(n.type));
  const keep = new Set(all.map((n) => n.id));
  const edges0: GraphEdge[] = out.edges.filter((e) => e.source !== e.target && keep.has(e.source) && keep.has(e.target));

  const degree = new Map<string, number>();
  for (const e of edges0) {
    degree.set(e.source, (degree.get(e.source) ?? 0) + 1);
    degree.set(e.target, (degree.get(e.target) ?? 0) + 1);
  }

  let chosen: GraphNode[] = all;
  const capped = all.length > MAP_CAP;
  if (capped) {
    chosen = [...all]
      .sort((a, b) => {
        const d = (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0);
        if (d) return d;
        if (a.main !== b.main) return a.main ? -1 : 1;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      })
      .slice(0, MAP_CAP);
  }

  const index = new Map<string, number>();
  const nodes: MapNode[] = chosen.map((n, i) => {
    index.set(n.id, i);
    return {
      id: n.id,
      name: n.name,
      type: n.type,
      main: n.main,
      is_self: n.is_self,
      is_agent: !!n.is_agent || n.type === 'agent',
      holder: n.holder ?? null,
      degree: 0,
      r: 0,
    };
  });
  const edges: MapEdge[] = [];
  for (const e of edges0) {
    const s = index.get(e.source);
    const t = index.get(e.target);
    if (s === undefined || t === undefined) continue;
    edges.push({ id: e.id, s, t, relation: e.relation });
    nodes[s].degree += 1;
    nodes[t].degree += 1;
  }
  for (const n of nodes) n.r = nodeRadius(n, n.degree);

  const signature = `${nodes.map((n) => n.id).join(',')}|${edges.map((e) => e.id).join(',')}`;
  return {
    nodes,
    edges,
    total: all.length,
    serverCut: out.nodes.length >= serverLimit,
    capped,
    signature: hash(signature),
  };
}

/** A short stable hash (djb2) so cache keys stay small. */
function hash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return `${s.length}:${(h >>> 0).toString(36)}`;
}

type SimNode = SimulationNodeDatum & { i: number; r: number };

/** Positions by filter combination, for this app session (DESIGN.md 4.9). */
const cache = new Map<string, { signature: string; byId: Map<string, [number, number]>; positions: Positions }>();

export function cachedLayout(filterKey: string, data: MapData): Positions | null {
  const hit = cache.get(filterKey);
  return hit && hit.signature === data.signature ? hit.positions : null;
}

/**
 * Force-directed layout, computed in chunks of ticks with a yield between them so the UI never
 * blocks. Unconnected nodes go on outer rings. Resolves with the positions; `cancel()` stops it.
 */
export function computeLayout(
  filterKey: string,
  data: MapData,
): { promise: Promise<Positions>; cancel: () => void } {
  let cancelled = false;
  const cancel = () => {
    cancelled = true;
  };
  const cached = cachedLayout(filterKey, data);
  if (cached) return { promise: Promise.resolve(cached), cancel };

  const promise = new Promise<Positions>((resolve, reject) => {
    const n = data.nodes.length;
    const connected = new Uint8Array(n);
    for (const e of data.edges) {
      connected[e.s] = 1;
      connected[e.t] = 1;
    }
    // Start from earlier positions when this filter was laid out before (data changed a little).
    const prev = cache.get(filterKey)?.byId;
    let warm = 0;
    const simNodes: SimNode[] = [];
    const simIndex = new Int32Array(n).fill(-1);
    data.nodes.forEach((node, i) => {
      if (!connected[i]) return;
      const p = prev?.get(node.id);
      if (p) warm++;
      simIndex[i] = simNodes.length;
      simNodes.push({ i, r: node.r, x: p?.[0], y: p?.[1] });
    });
    const links: SimulationLinkDatum<SimNode>[] = data.edges.map((e) => ({
      source: simIndex[e.s],
      target: simIndex[e.t],
    }));

    const sim = forceSimulation<SimNode>(simNodes)
      .force(
        'link',
        forceLink<SimNode, SimulationLinkDatum<SimNode>>(links)
          .distance((l) => 42 + ((l.source as SimNode).r + (l.target as SimNode).r))
          .strength(0.6),
      )
      .force('charge', forceManyBody<SimNode>().strength((d) => -40 - d.r * 6).distanceMax(600))
      .force('collide', forceCollide<SimNode>().radius((d) => d.r + 10).iterations(1))
      .force('x', forceX<SimNode>(0).strength(0.04))
      .force('y', forceY<SimNode>(0).strength(0.04))
      .stop();

    const mostlyWarm = simNodes.length > 0 && warm / simNodes.length > 0.8;
    const total = mostlyWarm ? WARM_TICKS : MAX_TICKS;
    if (mostlyWarm) sim.alpha(0.3);
    let done = 0;

    const step = () => {
      if (cancelled) return;
      try {
        const k = Math.min(TICKS_PER_CHUNK, total - done);
        sim.tick(k);
        done += k;
        if (done < total && sim.alpha() > sim.alphaMin()) {
          setTimeout(step, 0);
          return;
        }
        const positions = finish(data, simNodes, connected);
        const byId = new Map<string, [number, number]>();
        data.nodes.forEach((node, i) => byId.set(node.id, [positions.x[i], positions.y[i]]));
        cache.set(filterKey, { signature: data.signature, byId, positions });
        resolve(positions);
      } catch (err) {
        reject(err);
      }
    };
    setTimeout(step, 0);
  });
  return { promise, cancel };
}

/** Copy simulation positions out, centre them, and put unconnected nodes on rings around. */
function finish(data: MapData, simNodes: SimNode[], connected: Uint8Array): Positions {
  const n = data.nodes.length;
  const x = new Float32Array(n);
  const y = new Float32Array(n);
  let cx = 0;
  let cy = 0;
  for (const s of simNodes) {
    cx += s.x ?? 0;
    cy += s.y ?? 0;
  }
  if (simNodes.length) {
    cx /= simNodes.length;
    cy /= simNodes.length;
  }
  let maxR = 0;
  for (const s of simNodes) {
    const px = (s.x ?? 0) - cx;
    const py = (s.y ?? 0) - cy;
    x[s.i] = px;
    y[s.i] = py;
    maxR = Math.max(maxR, Math.hypot(px, py) + s.r);
  }

  const loose: number[] = [];
  for (let i = 0; i < n; i++) if (!connected[i]) loose.push(i);
  // Main first, so they sit on the inner ring; then by name for a calm, stable order.
  loose.sort((a, b) => {
    const A = data.nodes[a];
    const B = data.nodes[b];
    if (A.main !== B.main) return A.main ? -1 : 1;
    return A.name.localeCompare(B.name);
  });
  const SPACING = 44;
  let ring = simNodes.length ? maxR + 60 : loose.length > 1 ? 60 : 0;
  let placed = 0;
  while (placed < loose.length) {
    const capacity = ring === 0 ? 1 : Math.max(6, Math.floor((2 * Math.PI * ring) / SPACING));
    const count = Math.min(capacity, loose.length - placed);
    for (let j = 0; j < count; j++) {
      const a = (j / count) * 2 * Math.PI - Math.PI / 2;
      const i = loose[placed + j];
      x[i] = Math.cos(a) * ring;
      y[i] = Math.sin(a) * ring;
    }
    placed += count;
    ring = ring === 0 ? 60 : ring + SPACING;
  }
  return { x, y };
}

/** Bounds of the drawn nodes, radius included. */
export function boundsOf(data: MapData, p: Positions) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  data.nodes.forEach((node, i) => {
    minX = Math.min(minX, p.x[i] - node.r);
    minY = Math.min(minY, p.y[i] - node.r);
    maxX = Math.max(maxX, p.x[i] + node.r);
    maxY = Math.max(maxY, p.y[i] + node.r);
  });
  if (!Number.isFinite(minX)) return { minX: -50, minY: -50, maxX: 50, maxY: 50 };
  return { minX, minY, maxX, maxY };
}
