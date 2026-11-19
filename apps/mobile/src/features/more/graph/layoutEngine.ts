import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  forceZ,
} from 'd3-force-3d';
import { LEAF_RING, LEAF_RING_STEP, LINK_MAIN, type MapGraph } from './mapTypes';

/**
 * Stable placement of the map in 3D (MAP.md 8 "Place"). A page that has a place keeps it exactly;
 * new pages grow next to their neighbours; the whole map is laid out only the very first time.
 *
 * - Leaves (small things with exactly one line) sit on shells around their one neighbour.
 * - Core (everything else with lines) comes from a 3D force layout: a full seeded run the first
 *   time, or a local run where every known page is fixed and only new pages move. You sits at the
 *   origin. Lines to You and the Assistant do not pull (they link to almost everything and would
 *   squash the map into one ball around You), so friend circles and topics form their own clusters.
 * - Pages with no lines sit on an outer shell around everything else; its radius and next slot
 *   are kept, so new ones continue it.
 *
 * All work runs in short chunks with a yield between them, so the UI never blocks; `cancel()`
 * stops a job.
 */

/** The shell of pages with no lines: its radius and the next free slot. */
export type LooseSpiral = { r: number; next: number };

export type Placement = {
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  /** Indexes placed now that had no place before. Empty on the very first layout. */
  fresh: Set<number>;
  /** The shell, to continue next time (null: no page without lines has been placed yet). */
  loose: LooseSpiral | null;
};

/** What was on the map before: a graph and its positions (from the device cache or the last layout). */
export type PrevLayout = {
  graph: MapGraph;
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  loose?: LooseSpiral | null;
};

export type PlaceJob = { promise: Promise<Placement>; cancel: () => void };

type SimNode = {
  i: number;
  room: number;
  tier: number;
  fixed: boolean;
  index?: number;
  x?: number;
  y?: number;
  z?: number;
  vx?: number;
  vy?: number;
  vz?: number;
  fx?: number | null;
  fy?: number | null;
  fz?: number | null;
};
type SimLink = { source: number | SimNode; target: number | SimNode };

/** First run: at most this many ticks, or until alpha drops below ALPHA_MIN. */
const MAX_TICKS = 260;
/**
 * Big maps: a tick costs ~35 ms in Node (~0.45 s on the iOS Simulator) past this many core pages,
 * so the first layout gets fewer ticks (never under MIN_TICKS), and cools faster to match, so it
 * still settles rather than being cut off while hot. Maps up to BIG_CORE are laid out as before.
 */
const BIG_CORE = 2500;
const MIN_TICKS = 130;
const ALPHA_MIN = 0.005;
/** New pages only: this many ticks of the local simulation. */
const LOCAL_TICKS = 80;
/** Time budget of one chunk of work, ms. */
const CHUNK_MS = 10;
/** While the first layout runs, a scene is published at most this often, after this much work. */
const PUBLISH_MS = 300;
const PUBLISH_WORK_MS = 150;
/** Distance between small things on a shell, world units. */
const LEAF_GAP = 16;
/** Spacing of the shell of pages with no lines, and its gap to the map. */
const LOOSE_GAP = 26;
const LOOSE_MARGIN = 80;
/** First layout forces (MAP.md 8). */
const LINK_STRENGTH = 0.7;
const CHARGE_BASE = -40;
const CHARGE_PER_R = -4;
const CHARGE_MAX_DIST = 500;
const CENTRE_PULL = 0.05;
/** A line's pull is capped by its busiest end, so busy pages do not drag every circle into one heap. */
const LINK_BUSY = 8;
const COLLIDE_SOFT = 0.5;
/** Collision-only ticks after settling, to pull overlapping bubbles apart. */
const RELAX_TICKS = 40;
const RELAX_PAD = 3;
/** Groups: at least this many pages to get their own region; how far apart; how firmly held. */
const GROUP_MIN = 4;
const GROUP_SPREAD = 40;
const GROUP_PULL = 0.15;
const CROSS_GROUP_PULL = 0.05;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));
const TAU = Math.PI * 2;

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** Run `fn` on a later turn of the event loop (MessageChannel on web: setTimeout(0) is clamped there). */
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

/** Point k of n spread evenly over a unit sphere (a Fibonacci lattice), turned by `spin`. */
function spherePoint(k: number, n: number, spin: number): [number, number, number] {
  const y = 1 - (2 * (k + 0.5)) / n;
  const rad = Math.sqrt(Math.max(0, 1 - y * y));
  const a = k * GOLDEN + spin;
  return [Math.cos(a) * rad, y, Math.sin(a) * rad];
}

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

/** Roles (0 core, 1 leaf, 2 no lines): a leaf is a small thing with exactly one line, to a page that is not itself such a leaf. */
function rolesOf(graph: MapGraph) {
  const { nodes, edges, adj } = graph;
  const n = nodes.length;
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
  return { role, anchor };
}

const isHub = (graph: MapGraph) => (i: number) => graph.nodes[i].is_self || graph.nodes[i].is_agent;

/**
 * The islands the first layout gives their own region: a group per page (-1: none), numbered
 * biggest first. Small things that hang on one page go with it. Same groups as the layout's.
 */
export function islandsOf(graph: MapGraph): { of: Int32Array; count: number } {
  const hit = islandsCache.get(graph);
  if (hit) return hit;
  const n = graph.nodes.length;
  const { role, anchor } = rolesOf(graph);
  const core: number[] = [];
  for (let i = 0; i < n; i++) if (role[i] === 0) core.push(i);
  const group = groupsOf(graph, core, isHub(graph));
  const sizes = new Map<number, number>();
  for (const i of core) if (group[i] >= 0) sizes.set(group[i], (sizes.get(group[i]) ?? 0) + 1);
  const big = [...sizes.entries()].filter(([, c]) => c >= GROUP_MIN).sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  const renum = new Map(big.map(([g], k) => [g, k]));
  const of = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    const g = role[i] === 1 ? group[anchor[i]] : group[i];
    of[i] = renum.get(g) ?? -1;
  }
  const out = { of, count: big.length };
  islandsCache.set(graph, out);
  return out;
}

/**
 * Louvain is the costly part (tens of ms on a big map) and a graph never changes once prepared:
 * its groups and islands are worked out once per graph object, shared by the layout and the
 * renderer (which asks again on every rebuild). Callers must not change the arrays.
 */
const groupsCache = new WeakMap<MapGraph, Int32Array>();
const islandsCache = new WeakMap<MapGraph, { of: Int32Array; count: number }>();

/** `findGroups` over the graph's core (role 0) pages, once per graph. */
function groupsOf(graph: MapGraph, core: number[], hub: (i: number) => boolean): Int32Array {
  let group = groupsCache.get(graph);
  if (!group) {
    group = findGroups(graph, core, hub);
    groupsCache.set(graph, group);
  }
  return group;
}

function run(
  graph: MapGraph,
  prev: PrevLayout | null,
  onProgress: ((p: Placement) => void) | undefined,
  isCancelled: () => boolean,
  resolve: (p: Placement) => void,
  fail: (err: unknown) => void,
) {
  const { nodes, edges } = graph;
  const n = nodes.length;
  const x = new Float32Array(n);
  const y = new Float32Array(n);
  const z = new Float32Array(n);
  const known = new Uint8Array(n);

  const { role, anchor } = rolesOf(graph);

  // ---- what is already placed
  if (prev) {
    const pg = prev.graph;
    for (let i = 0; i < n; i++) {
      const j = pg.index.get(nodes[i].id);
      if (j === undefined) continue;
      const px = prev.x[j];
      const py = prev.y[j];
      const pz = prev.z[j];
      if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) continue;
      const pd = pg.nodes[j].degree;
      let keep: boolean;
      if (role[i] === 2) keep = pd === 0;
      else if (pd === 0) keep = false; // was on the outer shell: grow it in properly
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
        z[i] = pz;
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
  const firstRun = !prev || (core.length > 0 && knownCore === 0);
  if (firstRun) known.fill(0);

  // Room each page needs for the shells of small things around it.
  const leafCount = new Int32Array(n);
  for (let i = 0; i < n; i++) if (role[i] === 1) leafCount[anchor[i]]++;
  const room = (i: number) => {
    const c = leafCount[i];
    if (!c) return nodes[i].r;
    let shell = 0;
    let left = c;
    while (left > 0) {
      left -= shellCapacity(shell);
      if (left > 0) shell++;
    }
    return Math.max(nodes[i].r, LEAF_RING + shell * LEAF_RING_STEP + 7);
  };

  const fresh = new Set<number>();
  const prevLoose = firstRun ? null : (prev?.loose ?? null);
  const finishPlacement = (settled: boolean): Placement => {
    placeLeaves(graph, role, anchor, known, x, y, z);
    const loose = placeLoose(graph, role, known, x, y, z, prevLoose);
    if (settled && !firstRun) for (let i = 0; i < n; i++) if (!known[i]) fresh.add(i);
    return { x, y, z, fresh: settled ? fresh : new Set(), loose };
  };
  const hub = isHub(graph);

  const coreNew = core.filter((i) => !known[i]);
  if (coreNew.length === 0) {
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
    const s: SimNode = { i, room: room(i), tier: nodes[i].tier, fixed: fixed || pinSelf };
    if (fixed) Object.assign(s, { x: x[i], y: y[i], z: z[i], fx: x[i], fy: y[i], fz: z[i] });
    else if (pinSelf) Object.assign(s, { x: 0, y: 0, z: 0, fx: 0, fy: 0, fz: 0 });
    simNodes.push(s);
  }
  if (!firstRun) seedNewCore(graph, coreNew, role, known, simNodes, simIndex);

  // Groups (friend circles, a company and its people...) get their own region of space on a first
  // layout, so the map reads as clusters instead of one ball.
  const group = firstRun ? groupsOf(graph, core, hub) : null;
  const centre = new Map<number, [number, number, number]>();
  if (group) {
    const sizes = new Map<number, number>();
    for (const i of core) if (group[i] >= 0) sizes.set(group[i], (sizes.get(group[i]) ?? 0) + 1);
    const big = [...sizes.entries()].filter(([, c]) => c >= GROUP_MIN).sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    // Islands on a gently tilted plane: biggest groups nearest the middle, each placed at the
    // first point of a spiral where it overlaps no island already placed.
    const placedIslands: [number, number, number][] = [];
    for (const [g, size] of big) {
      const rg = GROUP_SPREAD * Math.cbrt(size);
      for (let k = 0; ; k++) {
        const d = 24 * Math.sqrt(k);
        const px = Math.cos(k * GOLDEN) * d;
        const pz = Math.sin(k * GOLDEN) * d;
        if (placedIslands.every(([qx, qz, qr]) => Math.hypot(px - qx, pz - qz) > (rg + qr) * 1.08)) {
          placedIslands.push([px, pz, rg]);
          const lift = (((hashId(String(g)) % 200) - 100) / 100) * rg * 0.25;
          centre.set(g, [px, lift, pz]);
          break;
        }
      }
    }
    for (const sn of simNodes) {
      const c = centre.get(group[sn.i]);
      if (!c || sn.fixed) continue;
      const h = hashId(nodes[sn.i].id);
      const [jx, jy, jz] = spherePoint(h % 101, 101, 0);
      sn.x = c[0] + jx * 30;
      sn.y = c[1] + jy * 30;
      sn.z = c[2] + jz * 30;
    }
  }
  const sameGroup = (a: number, b: number) => !group || (group[a] >= 0 && group[a] === group[b]);

  const links: SimLink[] = [];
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
  const sim = forceSimulation(simNodes, 3).stop();
  sim.randomSource?.(lcg(42));
  sim.force(
    'link',
    forceLink(links)
      .distance((l: SimLink) => {
        const a = l.source as SimNode;
        const b = l.target as SimNode;
        const base = a.tier === 0 && b.tier === 0 ? LINK_MAIN : 60;
        return base + Math.max(0, a.room - 20) + Math.max(0, b.room - 20);
      })
      .strength((l: SimLink) => {
        const a = l.source as SimNode;
        const b = l.target as SimNode;
        const busiest = Math.max(linkCount[a.index ?? 0], linkCount[b.index ?? 0], 1);
        // Lines between groups pull weakly, so groups keep their own space.
        return Math.min(LINK_STRENGTH, LINK_BUSY / busiest) * (sameGroup(a.i, b.i) ? 1 : CROSS_GROUP_PULL);
      }),
  );
  sim.force(
    'collide',
    forceCollide()
      .radius((d: SimNode) => d.room + 8)
      .strength(firstRun ? COLLIDE_SOFT : 1)
      .iterations(firstRun ? 1 : 2),
  );
  if (firstRun) {
    sim.force(
      'charge',
      forceManyBody()
        .strength((d: SimNode) => CHARGE_BASE + nodes[d.i].r * CHARGE_PER_R)
        .distanceMax(CHARGE_MAX_DIST),
    );
    const pullTo = (d: SimNode, axis: number) => centre.get(group ? group[d.i] : -1)?.[axis] ?? 0;
    const pull = (d: SimNode) => (centre.has(group ? group[d.i] : -1) ? GROUP_PULL : CENTRE_PULL);
    sim.force('x', forceX((d: SimNode) => pullTo(d, 0)).strength(pull));
    sim.force('y', forceY((d: SimNode) => pullTo(d, 1)).strength(pull));
    sim.force('z', forceZ((d: SimNode) => pullTo(d, 2)).strength(pull));
    sim.alphaMin(ALPHA_MIN);
  } else {
    sim.force('charge', forceManyBody().strength((d: SimNode) => (d.fixed ? 0 : -30)).distanceMax(300));
    sim.alpha(0.6);
    sim.alphaDecay(1 - Math.pow(ALPHA_MIN / 0.6, 1 / LOCAL_TICKS));
  }

  const maxTicks = firstRun ? firstTicks(simNodes.length) : LOCAL_TICKS;
  // Fewer ticks on a big map: cool to ALPHA_MIN by the last of them.
  if (firstRun && maxTicks < MAX_TICKS) sim.alphaDecay(1 - Math.pow(ALPHA_MIN, 1 / maxTicks));
  let ticks = 0;
  let relaxLeft = -1;
  let lastPublish = now();
  let workSincePublish = 0;
  const copyOut = () => {
    for (const s of simNodes) {
      if (s.fixed && known[s.i]) continue;
      x[s.i] = s.x ?? 0;
      y[s.i] = s.y ?? 0;
      z[s.i] = s.z ?? 0;
    }
  };
  const publish = () => {
    copyOut();
    const p = finishPlacement(false);
    // A copy: the job keeps writing into x / y / z, and every scene must be its own snapshot.
    onProgress?.({ ...p, x: Float32Array.from(p.x), y: Float32Array.from(p.y), z: Float32Array.from(p.z) });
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
          relaxLeft = RELAX_TICKS;
          sim.force('link', null).force('charge', null).force('x', null).force('y', null).force('z', null);
          sim.force('collide', forceCollide().radius((d: SimNode) => d.room + RELAX_PAD).iterations(3));
        }
      }
      while (relaxLeft > 0 && now() - start < CHUNK_MS) {
        sim.alpha(1);
        sim.tick(1);
        relaxLeft--;
      }
      workSincePublish += now() - start;

      // On a big map one tick fills a whole chunk: finishing and publishing get turns of their
      // own, so touches and frames run between any two pieces of work.
      const done = firstRun ? relaxLeft === 0 : ticks >= maxTicks || sim.alpha() < ALPHA_MIN;
      if (done) {
        later(() => guard(() => {
          copyOut();
          if (firstRun && graph.selfIndex < 0) recentre(simNodes, x, y, z);
          resolve(finishPlacement(true));
        }));
        return;
      }
      if (firstRun && onProgress && workSincePublish >= PUBLISH_WORK_MS && now() - lastPublish >= PUBLISH_MS) {
        later(() => guard(() => {
          lastPublish = now();
          workSincePublish = 0;
          publish();
          later(step);
        }));
        return;
      }
      later(step);
    } catch (err) {
      fail(err);
    }
  };
  const guard = (fn: () => void) => {
    if (isCancelled()) return;
    try {
      fn();
    } catch (err) {
      fail(err);
    }
  };

  later(() => {
    if (isCancelled()) return;
    try {
      if (firstRun && onProgress) {
        publish();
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
      let sz = 0;
      let c = 0;
      for (const hubs of [false, true]) {
        for (const ei of adj[i]) {
          const o = edges[ei].s === i ? edges[ei].t : edges[ei].s;
          if (!placed[o] || simIndex[o] < 0) continue;
          if ((nodes[o].is_self || nodes[o].is_agent) !== hubs) continue;
          const so = simNodes[simIndex[o]];
          sx += so.x ?? 0;
          sy += so.y ?? 0;
          sz += so.z ?? 0;
          c++;
        }
        if (c) break;
      }
      if (!c) {
        next.push(i);
        continue;
      }
      const h = hashId(nodes[i].id);
      const [ux, uy, uz] = spherePoint(h % 997, 997, 0);
      const d = c === 1 ? LINK_MAIN * 0.6 : 18 + (h % 13);
      const s = simNodes[simIndex[i]];
      s.x = sx / c + ux * d;
      s.y = sy / c + uy * d;
      s.z = sz / c + uz * d;
      seeded.push(i);
    }
    for (const i of seeded) placed[i] = 1;
    if (seeded.length === 0) break;
    left = next;
  }
  if (!left.length) return;
  // Whole new groups with no known neighbour: just outside everything already there.
  let maxR = 0;
  for (const s of simNodes) {
    if (!placed[s.i]) continue;
    maxR = Math.max(maxR, Math.hypot(s.x ?? 0, s.y ?? 0, s.z ?? 0) + s.room);
  }
  const ox = maxR + 160;
  left.forEach((i, k) => {
    const s = simNodes[simIndex[i]];
    const r = 20 * Math.cbrt(k + 0.5);
    const [ux, uy, uz] = spherePoint(k % 64, 64, k);
    s.x = ox + r * ux;
    s.y = r * uy;
    s.z = r * uz;
  });
}

/**
 * Groups by label propagation: each page takes the group most of its neighbours are in, until
 * nothing changes. Lines to You and the Assistant do not count (they join everything); sharing a
 * small thing (the same talk, event or photo) counts a little. Returns a group per node (-1: none).
 */
function findGroups(graph: MapGraph, core: number[], hub: (i: number) => boolean): Int32Array {
  const { nodes, edges, adj } = graph;
  const n = nodes.length;
  const inCore = new Uint8Array(n);
  for (const i of core) if (!hub(i)) inCore[i] = 1;
  const weights: Map<number, number>[] = Array.from({ length: n }, () => new Map());
  const add = (a: number, b: number, w: number) => {
    weights[a].set(b, (weights[a].get(b) ?? 0) + w);
    weights[b].set(a, (weights[b].get(a) ?? 0) + w);
  };
  for (const e of edges) {
    if (e.s === e.t || hub(e.s) || hub(e.t)) continue;
    if (inCore[e.s] && inCore[e.t]) add(e.s, e.t, 3);
  }
  // Pages that share a small thing belong together a little.
  for (let x = 0; x < n; x++) {
    if (inCore[x] || hub(x) || nodes[x].tier === 0) continue;
    const around: number[] = [];
    for (const ei of adj[x]) {
      const o = edges[ei].s === x ? edges[ei].t : edges[ei].s;
      if (inCore[o]) around.push(o);
    }
    if (around.length < 2 || around.length > 12) continue;
    for (let a = 0; a < around.length; a++) for (let b = a + 1; b < around.length; b++) add(around[a], around[b], 1);
  }
  const members = core.filter((i) => inCore[i]);
  const local = new Int32Array(n).fill(-1);
  members.forEach((i, k) => (local[i] = k));
  const adjW: Map<number, number>[] = members.map((i) => {
    const m = new Map<number, number>();
    for (const [o, w] of weights[i]) if (local[o] >= 0) m.set(local[o], w);
    return m;
  });
  const comm = louvain(adjW);
  const label = new Int32Array(n).fill(-1);
  members.forEach((i, k) => (label[i] = comm[k]));
  return label;
}

/**
 * Louvain communities: move each page to the neighbouring group that raises modularity most,
 * until nothing moves; then treat each group as one page and repeat. Deterministic (fixed order).
 * `adj[k]` maps neighbour -> weight (symmetric). Returns a community number per page.
 */
export function louvain(adj: Map<number, number>[], levels = 6): Int32Array {
  const n0 = adj.length;
  let owner = Int32Array.from({ length: n0 }, (_, i) => i); // page -> current super node
  let graph = adj;
  for (let level = 0; level < levels; level++) {
    const n = graph.length;
    const k = new Float64Array(n);
    let m2 = 0;
    for (let i = 0; i < n; i++) {
      for (const w of graph[i].values()) k[i] += w;
      m2 += k[i];
    }
    if (m2 === 0) break;
    const comm = Int32Array.from({ length: n }, (_, i) => i);
    const tot = Float64Array.from(k);
    let movedAny = false;
    for (let pass = 0; pass < 20; pass++) {
      let moved = 0;
      for (let i = 0; i < n; i++) {
        const ci = comm[i];
        const toComm = new Map<number, number>();
        for (const [j, w] of graph[i]) {
          if (j === i) continue;
          toComm.set(comm[j], (toComm.get(comm[j]) ?? 0) + w);
        }
        tot[ci] -= k[i];
        let best = ci;
        let bestGain = (toComm.get(ci) ?? 0) - (tot[ci] * k[i]) / m2;
        for (const [c, w] of toComm) {
          const gain = w - (tot[c] * k[i]) / m2;
          if (gain > bestGain + 1e-12 || (Math.abs(gain - bestGain) <= 1e-12 && c < best && c !== ci && gain > 0)) {
            best = c;
            bestGain = gain;
          }
        }
        tot[best] += k[i];
        if (best !== ci) {
          comm[i] = best;
          moved++;
        }
      }
      if (!moved) break;
      movedAny = true;
    }
    if (!movedAny) break;
    // Renumber and fold each group into one node.
    const id = new Map<number, number>();
    for (let i = 0; i < n; i++) if (!id.has(comm[i])) id.set(comm[i], id.size);
    const next: Map<number, number>[] = Array.from({ length: id.size }, () => new Map());
    for (let i = 0; i < n; i++) {
      const a = id.get(comm[i])!;
      for (const [j, w] of graph[i]) {
        const b = id.get(comm[j])!;
        next[a].set(b, (next[a].get(b) ?? 0) + w);
      }
    }
    owner = owner.map((o) => id.get(comm[o])!);
    graph = next;
  }
  return owner;
}

/** Ticks of a first layout of `core` pages (MAX_TICKS up to BIG_CORE, fewer past it). */
function firstTicks(core: number) {
  if (core <= BIG_CORE) return MAX_TICKS;
  return Math.max(MIN_TICKS, Math.round((MAX_TICKS * BIG_CORE) / core));
}

/** Keep the first layout around the origin. */
function recentre(simNodes: SimNode[], x: Float32Array, y: Float32Array, z: Float32Array) {
  if (!simNodes.length) return;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const s of simNodes) {
    cx += x[s.i];
    cy += y[s.i];
    cz += z[s.i];
  }
  cx /= simNodes.length;
  cy /= simNodes.length;
  cz /= simNodes.length;
  for (const s of simNodes) {
    x[s.i] -= cx;
    y[s.i] -= cy;
    z[s.i] -= cz;
  }
}

function shellRadius(shell: number) {
  return LEAF_RING + shell * LEAF_RING_STEP;
}

function shellCapacity(shell: number) {
  const r = shellRadius(shell);
  return Math.max(8, Math.floor((4 * Math.PI * r * r) / (LEAF_GAP * LEAF_GAP)));
}

/**
 * Small things with one line, on shells around that page. Known ones keep their place and hold
 * their slot; new ones (sorted by type, then name) take the next free slots.
 */
function placeLeaves(
  graph: MapGraph,
  role: Uint8Array,
  anchor: Int32Array,
  known: Uint8Array,
  x: Float32Array,
  y: Float32Array,
  z: Float32Array,
) {
  const { nodes } = graph;
  const byAnchor = new Map<number, number[]>();
  for (let i = 0; i < nodes.length; i++) {
    if (role[i] !== 1) continue;
    const list = byAnchor.get(anchor[i]);
    if (list) list.push(i);
    else byAnchor.set(anchor[i], [i]);
  }
  for (const [a, leaves] of byAnchor) {
    const spin = ((hashId(nodes[a].id) % 3600) / 3600) * TAU;
    const knownLeaves = leaves.filter((i) => known[i]);
    const fresh = leaves.filter((i) => !known[i]);
    if (!fresh.length) continue;
    fresh.sort((p, q) => {
      const P = nodes[p];
      const Q = nodes[q];
      if (P.type !== Q.type) return P.type < Q.type ? -1 : 1;
      if (P.name !== Q.name) return P.name < Q.name ? -1 : 1;
      return P.id < Q.id ? -1 : 1;
    });
    const free = (px: number, py: number, pz: number) =>
      knownLeaves.every((j) => Math.hypot(x[j] - px, y[j] - py, z[j] - pz) > LEAF_GAP * 0.7);
    let shell = 0;
    let slot = 0;
    for (const i of fresh) {
      for (;;) {
        const cap = shellCapacity(shell);
        const [ux, uy, uz] = spherePoint(slot, cap, spin + shell * GOLDEN);
        const rr = shellRadius(shell);
        const px = x[a] + ux * rr;
        const py = y[a] + uy * rr;
        const pz = z[a] + uz * rr;
        slot++;
        if (slot >= cap) {
          shell++;
          slot = 0;
        }
        if (free(px, py, pz)) {
          x[i] = px;
          y[i] = py;
          z[i] = pz;
          knownLeaves.push(i);
          break;
        }
      }
    }
  }
}

/**
 * Pages with no lines: rings around the edge of the map, in its plane, by name. The first ring
 * sits LOOSE_MARGIN past the map; later pages continue from its next free slot, and a full ring
 * starts a wider one.
 */
function placeLoose(
  graph: MapGraph,
  role: Uint8Array,
  known: Uint8Array,
  x: Float32Array,
  y: Float32Array,
  z: Float32Array,
  prev: LooseSpiral | null,
): LooseSpiral | null {
  const { nodes } = graph;
  const fresh: number[] = [];
  let maxR = 0;
  for (let i = 0; i < nodes.length; i++) {
    if (role[i] === 2) {
      if (!known[i]) fresh.push(i);
    } else maxR = Math.max(maxR, Math.hypot(x[i], z[i]) + nodes[i].r);
  }
  if (!fresh.length) return prev;
  fresh.sort((p, q) => {
    const P = nodes[p].name.toLowerCase();
    const Q = nodes[q].name.toLowerCase();
    return P < Q ? -1 : P > Q ? 1 : nodes[p].id < nodes[q].id ? -1 : 1;
  });
  let r = prev ? prev.r : maxR + LOOSE_MARGIN;
  let k = prev ? prev.next : 0;
  for (const i of fresh) {
    let cap = Math.max(12, Math.floor((2 * Math.PI * r) / LOOSE_GAP));
    if (k >= cap) {
      r += LOOSE_GAP;
      k = 0;
      cap = Math.max(12, Math.floor((2 * Math.PI * r) / LOOSE_GAP));
    }
    const a = (k / cap) * TAU;
    x[i] = Math.cos(a) * r;
    y[i] = 0;
    z[i] = Math.sin(a) * r;
    k++;
  }
  return { r, next: k };
}

/** A small deterministic random source for the simulation. */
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
