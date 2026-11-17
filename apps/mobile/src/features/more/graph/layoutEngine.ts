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
import { LEAF_RING, LEAF_RING_STEP, LINK_MAIN, type MapGraph } from './mapTypes';

/**
 * Stable placement of the map (MAP.md 8 "Place"). A page that has a place keeps it exactly; new
 * pages grow next to their neighbours; the whole map is laid out only the very first time.
 *
 * - Leaves (small things with exactly one line) sit on rings around their one neighbour.
 * - Core (everything else with lines) comes from d3-force: a full seeded run the first time, or a
 *   local run where every known page is fixed and only new pages move. You sits at (0, 0). Lines
 *   to You and the Assistant do not pull (they link to almost everything and would squash the map
 *   into one disc around You), so friend circles and topics form their own neighbourhoods.
 * - Pages with no lines sit on a loose spiral below and to the right of everything else; the
 *   spiral's origin and next slot are kept, so new ones continue it.
 *
 * All work runs in short chunks with a yield between them, so the UI never blocks; `cancel()`
 * stops a job.
 */

/** The spiral of pages with no lines: its centre and the next free step. */
export type LooseSpiral = { ox: number; oy: number; next: number };

export type Placement = {
  x: Float32Array;
  y: Float32Array;
  /** Indexes placed now that had no place before. Empty on the very first layout. */
  fresh: Set<number>;
  /** The spiral, to continue next time (null: no page without lines has been placed yet). */
  loose: LooseSpiral | null;
};

/** What was on the map before: a graph and its positions (from the device cache or the last layout). */
export type PrevLayout = { graph: MapGraph; x: Float32Array; y: Float32Array; loose?: LooseSpiral | null };

export type PlaceJob = { promise: Promise<Placement>; cancel: () => void };

/** First run: at most this many ticks, or until alpha drops below ALPHA_MIN. */
const MAX_TICKS = 300;
const ALPHA_MIN = 0.005;
/** New pages only: this many ticks of the local simulation. */
const LOCAL_TICKS = 80;
/** Time budget of one chunk of work, ms. */
const CHUNK_MS = 8;
/**
 * While the first layout runs, a scene is published at most this often (ms of wall time), and only
 * after at least PUBLISH_WORK_MS of layout work since the last one, so slow drawing of each scene
 * cannot starve the layout itself.
 */
const PUBLISH_MS = 250;
const PUBLISH_WORK_MS = 120;
/** Distance between small things on a ring, world units. */
const LEAF_GAP = 18;
/** Spacing of the spiral of pages with no lines. */
const LOOSE_GAP = 30;
/** Gap between the map and the nearest point of that spiral. */
const LOOSE_MARGIN = 40;
/** First layout forces (MAP.md 8). */
const LINK_STRENGTH = 0.7;
const CHARGE_BASE = -30;
const CHARGE_PER_R = -3;
const CHARGE_MAX_DIST = 400;
const CENTRE_PULL = 0.06;
/**
 * A line's pull is capped by its busiest end: min(LINK_STRENGTH, LINK_BUSY / lines at that end).
 * Busy pages (big companies, places) then do not drag every circle into one heap.
 */
const LINK_BUSY = 8;
/** Collision while settling is soft (so neighbourhoods can form)... */
const COLLIDE_SOFT = 0.5;
/** ...then this many collision-only ticks pull overlapping bubbles apart. */
const RELAX_TICKS = 60;
const RELAX_PAD = 3;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));
const TAU = Math.PI * 2;

type SimNode = SimulationNodeDatum & { i: number; room: number; tier: number; fixed: boolean };

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/**
 * Run `fn` on a later turn of the event loop, after pending UI work. On web a MessageChannel:
 * nested setTimeout(0) is clamped to 4 ms there and slowed to once a second in a background tab.
 * Elsewhere setTimeout(0).
 */
const later: (fn: () => void) => void = (() => {
  if (typeof MessageChannel === 'undefined' || typeof document === 'undefined') return (fn) => void setTimeout(fn, 0);
  const queue: (() => void)[] = [];
  const channel = new MessageChannel();
  channel.port1.onmessage = () => queue.shift()?.();
  return (fn) => {
    queue.push(fn);
    channel.port2.postMessage(0);
  };
})();

/**
 * Place every page of `graph`. `prev` gives known places; null means a first layout.
 * `onProgress` is called with intermediate placements while a first layout settles.
 */
export function placeGraph(graph: MapGraph, prev: PrevLayout | null, onProgress?: (p: Placement) => void): PlaceJob {
  let cancelled = false;
  const cancel = () => {
    cancelled = true;
  };
  const promise = new Promise<Placement>((resolve, reject) => {
    const fail = (err: unknown) => {
      if (!cancelled) reject(err instanceof Error ? err : new Error(String(err)));
    };
    later(() => {
      if (cancelled) return;
      try {
        run(graph, prev, onProgress, () => cancelled, resolve, fail);
      } catch (err) {
        fail(err);
      }
    });
  });
  return { promise, cancel };
}

function run(
  graph: MapGraph,
  prev: PrevLayout | null,
  onProgress: ((p: Placement) => void) | undefined,
  isCancelled: () => boolean,
  resolve: (p: Placement) => void,
  fail: (err: unknown) => void,
) {
  const { nodes, edges, adj } = graph;
  const n = nodes.length;
  const x = new Float32Array(n);
  const y = new Float32Array(n);
  const known = new Uint8Array(n);

  // ---- roles (0 core, 1 leaf, 2 no lines): leaf = small thing with exactly one line, to a page that is not itself such a leaf.
  const anchor = new Int32Array(n).fill(-1);
  const role = new Uint8Array(n);
  const otherEnd = (i: number, ei: number) => (edges[ei].s === i ? edges[ei].t : edges[ei].s);
  const oneLineSmall = (i: number) => nodes[i].tier === 1 && nodes[i].degree === 1;
  for (let i = 0; i < n; i++) {
    if (nodes[i].degree === 0) role[i] = 2;
    else if (oneLineSmall(i) && !oneLineSmall(otherEnd(i, adj[i][0]))) {
      role[i] = 1;
      anchor[i] = otherEnd(i, adj[i][0]);
    } else role[i] = 0;
  }

  // ---- what is already placed (MAP.md 8, 1 and 2)
  if (prev) {
    const pg = prev.graph;
    for (let i = 0; i < n; i++) {
      const j = pg.index.get(nodes[i].id);
      if (j === undefined) continue;
      const px = prev.x[j];
      const py = prev.y[j];
      if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
      const pd = pg.nodes[j].degree;
      let keep: boolean;
      if (role[i] === 2) keep = pd === 0;
      else if (pd === 0) keep = false; // was on the spiral of pages with no lines: grow it in properly
      else if (role[i] === 0) keep = true;
      else {
        // A leaf stays unless its one neighbour changed.
        const wasLeaf = pg.nodes[j].tier === 1 && pd === 1;
        if (!wasLeaf) keep = true;
        else {
          const pe = pg.edges[pg.adj[j][0]];
          const prevAnchorId = pg.nodes[pe.s === j ? pe.t : pe.s].id;
          keep = prevAnchorId === nodes[anchor[i]].id;
        }
      }
      if (keep) {
        known[i] = 1;
        x[i] = px;
        y[i] = py;
      }
    }
  }

  const core: number[] = [];
  let knownCore = 0;
  for (let i = 0; i < n; i++) {
    if (role[i] !== 0) continue;
    core.push(i);
    if (known[i]) knownCore++;
  }
  // No known page among the core: lay everything out from scratch.
  const firstRun = !prev || (core.length > 0 && knownCore === 0);
  if (firstRun) known.fill(0);

  // Room each page needs for the rings of small things around it.
  const leafCount = new Int32Array(n);
  for (let i = 0; i < n; i++) if (role[i] === 1) leafCount[anchor[i]]++;
  const room = (i: number) => {
    const c = leafCount[i];
    if (!c) return nodes[i].r;
    let ring = 0;
    let left = c;
    while (left > 0) {
      left -= ringCapacity(ring);
      if (left > 0) ring++;
    }
    return Math.max(nodes[i].r, LEAF_RING + ring * LEAF_RING_STEP + 7);
  };

  const fresh = new Set<number>();
  const prevLoose = firstRun ? null : (prev?.loose ?? null);
  const finishPlacement = (settled: boolean): Placement => {
    placeLeaves(graph, role, anchor, known, x, y);
    const loose = placeLoose(graph, role, known, x, y, prevLoose);
    if (settled && !firstRun) for (let i = 0; i < n; i++) if (!known[i]) fresh.add(i);
    return { x, y, fresh: settled ? fresh : new Set(), loose };
  };
  /** You and the Assistant: their lines do not pull in the simulation. */
  const hub = (i: number) => nodes[i].is_self || nodes[i].is_agent;

  const coreNew = core.filter((i) => !known[i]);
  if (coreNew.length === 0) {
    // Nothing to simulate: every page with lines already has its place.
    later(() => {
      if (isCancelled()) return;
      try {
        resolve(finishPlacement(true));
      } catch (err) {
        fail(err);
      }
    });
    return;
  }

  // ---- the simulation
  const simIndex = new Int32Array(n).fill(-1);
  const simNodes: SimNode[] = [];
  const order = firstRun ? [...core].sort((a, b) => nodes[a].rank - nodes[b].rank) : core;
  for (const i of order) {
    simIndex[i] = simNodes.length;
    const fixed = !!known[i];
    const pinSelf = firstRun && nodes[i].is_self;
    simNodes.push({
      i,
      room: room(i),
      tier: nodes[i].tier,
      fixed: fixed || pinSelf,
      ...(fixed ? { x: x[i], y: y[i], fx: x[i], fy: y[i] } : pinSelf ? { x: 0, y: 0, fx: 0, fy: 0 } : {}),
    });
  }
  if (!firstRun) seedNewCore(graph, coreNew, role, known, simNodes, simIndex);

  const links: SimulationLinkDatum<SimNode>[] = [];
  for (const e of edges) {
    const s = simIndex[e.s];
    const t = simIndex[e.t];
    if (s < 0 || t < 0) continue;
    if (hub(e.s) || hub(e.t)) continue;
    if (!firstRun && simNodes[s].fixed && simNodes[t].fixed) continue;
    links.push({ source: s, target: t });
  }

  const linkCount = new Int32Array(simNodes.length);
  for (const l of links) {
    linkCount[l.source as number]++;
    linkCount[l.target as number]++;
  }
  const sim = forceSimulation<SimNode>(simNodes).stop();
  sim.randomSource(lcg(42));
  sim.force(
    'link',
    forceLink<SimNode, SimulationLinkDatum<SimNode>>(links).distance((l) => {
      const a = l.source as SimNode;
      const b = l.target as SimNode;
      const base = a.tier === 0 && b.tier === 0 ? LINK_MAIN : 60;
      // Pages with rings of small things need their rings' room on top of the line.
      return base + Math.max(0, a.room - 20) + Math.max(0, b.room - 20);
    }).strength((l) => {
      const busiest = Math.max(linkCount[(l.source as SimNode).index ?? 0], linkCount[(l.target as SimNode).index ?? 0], 1);
      return Math.min(LINK_STRENGTH, LINK_BUSY / busiest);
    }),
  );
  sim.force(
    'collide',
    forceCollide<SimNode>()
      .radius((d) => d.room + 8)
      .strength(firstRun ? COLLIDE_SOFT : 1)
      .iterations(firstRun ? 1 : 2),
  );
  if (firstRun) {
    sim.force(
      'charge',
      forceManyBody<SimNode>()
        .strength((d) => CHARGE_BASE + nodes[d.i].r * CHARGE_PER_R)
        .distanceMax(CHARGE_MAX_DIST),
    );
    sim.force('x', forceX<SimNode>(0).strength(CENTRE_PULL));
    sim.force('y', forceY<SimNode>(0).strength(CENTRE_PULL));
    sim.alphaMin(ALPHA_MIN);
  } else {
    // Only new pages push each other apart a little; known pages are fixed and do not push.
    sim.force('charge', forceManyBody<SimNode>().strength((d) => (d.fixed ? 0 : -30)).distanceMax(300));
    sim.alpha(0.6);
    sim.alphaDecay(1 - Math.pow(ALPHA_MIN / 0.6, 1 / LOCAL_TICKS));
  }

  const maxTicks = firstRun ? MAX_TICKS : LOCAL_TICKS;
  let ticks = 0;
  /** First run, after settling: collision-only ticks left (-1: not started). */
  let relaxLeft = -1;
  let lastPublish = now();
  let workSincePublish = 0;
  const copyOut = () => {
    for (const s of simNodes) {
      if (s.fixed && known[s.i]) continue;
      x[s.i] = s.x ?? 0;
      y[s.i] = s.y ?? 0;
    }
  };

  const step = () => {
    if (isCancelled()) return;
    try {
      const start = now();
      if (relaxLeft < 0) {
        do {
          sim.tick(1);
          ticks++;
        } while (ticks < maxTicks && sim.alpha() >= ALPHA_MIN && now() - start < CHUNK_MS);
        if (firstRun && (ticks >= maxTicks || sim.alpha() < ALPHA_MIN)) {
          // Settled: now only push overlapping bubbles apart.
          relaxLeft = RELAX_TICKS;
          sim.force('link', null).force('charge', null).force('x', null).force('y', null);
          sim.force('collide', forceCollide<SimNode>().radius((d) => d.room + RELAX_PAD).iterations(3));
        }
      }
      while (relaxLeft > 0 && now() - start < CHUNK_MS) {
        sim.alpha(1);
        sim.tick(1);
        relaxLeft--;
      }
      workSincePublish += now() - start;

      const done = firstRun ? relaxLeft === 0 : ticks >= maxTicks || sim.alpha() < ALPHA_MIN;
      if (done) {
        copyOut();
        // You is pinned at the origin; without You, keep the layout around it.
        if (firstRun && graph.selfIndex < 0) recentre(simNodes, x, y);
        resolve(finishPlacement(true));
        return;
      }
      if (firstRun && onProgress && workSincePublish >= PUBLISH_WORK_MS && now() - lastPublish >= PUBLISH_MS) {
        lastPublish = now();
        workSincePublish = 0;
        copyOut();
        // A copy: the job keeps writing into x / y, and every scene must be its own snapshot.
        const p = finishPlacement(false);
        onProgress({ ...p, x: Float32Array.from(p.x), y: Float32Array.from(p.y) });
      }
      later(step);
    } catch (err) {
      fail(err);
    }
  };

  // The first run shows something at once (the starting spiral), then settles. Even that waits
  // for the next turn, so the caller (a React effect) returns at once.
  later(() => {
    if (isCancelled()) return;
    try {
      if (firstRun && onProgress) {
        copyOut();
        const p = finishPlacement(false);
        onProgress({ ...p, x: Float32Array.from(p.x), y: Float32Array.from(p.y) });
        lastPublish = now();
      }
      later(step);
    } catch (err) {
      fail(err);
    }
  });
}

/** New core pages start at the middle of their placed neighbours, a little off by their id. */
function seedNewCore(
  graph: MapGraph,
  coreNew: number[],
  role: Uint8Array,
  known: Uint8Array,
  simNodes: SimNode[],
  simIndex: Int32Array,
) {
  const { nodes, edges, adj } = graph;
  const placed = new Uint8Array(nodes.length);
  for (let i = 0; i < nodes.length; i++) if (known[i] && role[i] === 0) placed[i] = 1;
  let left = coreNew.slice();
  while (left.length) {
    const next: number[] = [];
    const seeded: number[] = [];
    for (const i of left) {
      let sx = 0;
      let sy = 0;
      let c = 0;
      // Placed neighbours other than You and the Assistant first; those two only when alone.
      for (const hubs of [false, true]) {
        for (const ei of adj[i]) {
          const o = edges[ei].s === i ? edges[ei].t : edges[ei].s;
          if (!placed[o] || simIndex[o] < 0) continue;
          if ((nodes[o].is_self || nodes[o].is_agent) !== hubs) continue;
          const so = simNodes[simIndex[o]];
          sx += so.x ?? 0;
          sy += so.y ?? 0;
          c++;
        }
        if (c) break;
      }
      if (!c) {
        next.push(i);
        continue;
      }
      const h = hashId(nodes[i].id);
      const a = ((h % 3600) / 3600) * TAU;
      const d = c === 1 ? LINK_MAIN * 0.6 : 18 + (h % 13);
      const s = simNodes[simIndex[i]];
      s.x = sx / c + Math.cos(a) * d;
      s.y = sy / c + Math.sin(a) * d;
      seeded.push(i);
    }
    for (const i of seeded) placed[i] = 1;
    if (seeded.length === 0) break;
    left = next;
  }
  if (!left.length) return;
  // Whole new groups with no known neighbour: to the right of everything already there.
  let maxX = -Infinity;
  let sumY = 0;
  let c = 0;
  for (const s of simNodes) {
    if (!placed[s.i]) continue;
    maxX = Math.max(maxX, (s.x ?? 0) + s.room);
    sumY += s.y ?? 0;
    c++;
  }
  const ox = Number.isFinite(maxX) ? maxX + 160 : 0;
  const oy = c ? sumY / c : 0;
  left.forEach((i, k) => {
    const s = simNodes[simIndex[i]];
    const r = 20 * Math.sqrt(k + 0.5);
    s.x = ox + r * Math.cos(k * GOLDEN);
    s.y = oy + r * Math.sin(k * GOLDEN);
  });
}

/** Keep the first layout around the origin. */
function recentre(simNodes: SimNode[], x: Float32Array, y: Float32Array) {
  if (!simNodes.length) return;
  let cx = 0;
  let cy = 0;
  for (const s of simNodes) {
    cx += x[s.i];
    cy += y[s.i];
  }
  cx /= simNodes.length;
  cy /= simNodes.length;
  for (const s of simNodes) {
    x[s.i] -= cx;
    y[s.i] -= cy;
  }
}

function ringRadius(ring: number) {
  return LEAF_RING + ring * LEAF_RING_STEP;
}

function ringCapacity(ring: number) {
  return Math.max(6, Math.floor((TAU * ringRadius(ring)) / LEAF_GAP));
}

/**
 * Small things with one line, on rings around that page. Known ones keep their place and hold
 * their slot; new ones (sorted by type, then name) take the next free slots.
 */
function placeLeaves(graph: MapGraph, role: Uint8Array, anchor: Int32Array, known: Uint8Array, x: Float32Array, y: Float32Array) {
  const { nodes } = graph;
  const byAnchor = new Map<number, number[]>();
  for (let i = 0; i < nodes.length; i++) {
    if (role[i] !== 1) continue;
    const list = byAnchor.get(anchor[i]);
    if (list) list.push(i);
    else byAnchor.set(anchor[i], [i]);
  }
  for (const [a, leaves] of byAnchor) {
    const ax = x[a];
    const ay = y[a];
    const base = ((hashId(nodes[a].id) % 3600) / 3600) * TAU;
    const angleOf = (ring: number, slot: number) => base + ring * GOLDEN + (slot * TAU) / ringCapacity(ring);
    const taken = new Set<string>();
    const fresh: number[] = [];
    for (const i of leaves) {
      if (!known[i]) {
        fresh.push(i);
        continue;
      }
      const dx = x[i] - ax;
      const dy = y[i] - ay;
      const ring = Math.max(0, Math.round((Math.hypot(dx, dy) - LEAF_RING) / LEAF_RING_STEP));
      const cap = ringCapacity(ring);
      let rel = Math.atan2(dy, dx) - base - ring * GOLDEN;
      rel = ((rel % TAU) + TAU) % TAU;
      taken.add(`${ring}:${Math.round((rel / TAU) * cap) % cap}`);
    }
    if (!fresh.length) continue;
    fresh.sort((p, q) => {
      const P = nodes[p];
      const Q = nodes[q];
      if (P.type !== Q.type) return P.type < Q.type ? -1 : 1;
      if (P.name !== Q.name) return P.name < Q.name ? -1 : 1;
      return P.id < Q.id ? -1 : 1;
    });
    let ring = 0;
    let slot = 0;
    for (const i of fresh) {
      while (taken.has(`${ring}:${slot}`)) {
        slot++;
        if (slot >= ringCapacity(ring)) {
          ring++;
          slot = 0;
        }
      }
      taken.add(`${ring}:${slot}`);
      const ang = angleOf(ring, slot);
      const rr = ringRadius(ring);
      x[i] = ax + Math.cos(ang) * rr;
      y[i] = ay + Math.sin(ang) * rr;
    }
  }
}

/**
 * Pages with no lines: a loose spiral below and to the right of everything else, by name. The
 * first time, its centre is put so its outer edge sits LOOSE_MARGIN past the map; later pages
 * continue the same spiral from its next free step.
 */
function placeLoose(
  graph: MapGraph,
  role: Uint8Array,
  known: Uint8Array,
  x: Float32Array,
  y: Float32Array,
  prev: LooseSpiral | null,
): LooseSpiral | null {
  const { nodes } = graph;
  const fresh: number[] = [];
  let looseCount = 0;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const grid = new Map<string, number[]>();
  const cell = (v: number) => Math.floor(v / LOOSE_GAP);
  const put = (px: number, py: number) => {
    const key = `${cell(px)},${cell(py)}`;
    const list = grid.get(key);
    if (list) list.push(px, py);
    else grid.set(key, [px, py]);
  };
  for (let i = 0; i < nodes.length; i++) {
    if (role[i] === 2) {
      looseCount++;
      if (!known[i]) {
        fresh.push(i);
        continue;
      }
    } else {
      maxX = Math.max(maxX, x[i] + nodes[i].r);
      maxY = Math.max(maxY, y[i] + nodes[i].r);
    }
    put(x[i], y[i]);
  }
  if (!fresh.length) return prev;
  fresh.sort((p, q) => {
    const P = nodes[p].name.toLowerCase();
    const Q = nodes[q].name.toLowerCase();
    return P < Q ? -1 : P > Q ? 1 : nodes[p].id < nodes[q].id ? -1 : 1;
  });
  const stepR = (k: number) => LOOSE_GAP * 0.62 * Math.sqrt(k + 0.5);
  let ox: number;
  let oy: number;
  let k: number;
  if (prev) {
    ({ ox, oy } = prev);
    k = prev.next;
  } else {
    // The spiral's radius once it holds them all; its edge sits LOOSE_MARGIN past the map (diagonally).
    const spread = stepR(looseCount) / Math.SQRT2;
    ox = Number.isFinite(maxX) ? maxX + LOOSE_MARGIN + spread : 0;
    oy = Number.isFinite(maxY) ? maxY + LOOSE_MARGIN + spread : 0;
    k = 0;
  }
  const near = (px: number, py: number) => {
    const cx = cell(px);
    const cy = cell(py);
    for (let gx = cx - 1; gx <= cx + 1; gx++) {
      for (let gy = cy - 1; gy <= cy + 1; gy++) {
        const list = grid.get(`${gx},${gy}`);
        if (!list) continue;
        for (let j = 0; j < list.length; j += 2) {
          if (Math.hypot(list[j] - px, list[j + 1] - py) < LOOSE_GAP * 0.9) return true;
        }
      }
    }
    return false;
  };
  const limit = k + 100000;
  for (const i of fresh) {
    let px = 0;
    let py = 0;
    do {
      const r = stepR(k);
      px = ox + r * Math.cos(k * GOLDEN);
      py = oy + r * Math.sin(k * GOLDEN);
      k++;
    } while (near(px, py) && k < limit);
    x[i] = px;
    y[i] = py;
    put(px, py);
  }
  return { ox, oy, next: k };
}

/** A small deterministic random source for d3-force. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function hashId(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
