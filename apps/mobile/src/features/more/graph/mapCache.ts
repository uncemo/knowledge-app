import type { OpinionHolder } from '@/src/api/types';
import { kvDelete, kvGet, kvSet } from '@/src/storage';
import type { LooseSpiral } from './layoutEngine';
import type { MapCamera, MapGraph } from './mapTypes';
import { buildGraph, type RawEdge, type RawNode } from './prepare';

/**
 * The map on the device (MAP.md 8 "Cache"): the last laid-out map, so the tab shows it at once,
 * and the last camera, so it opens where it was left. A bad or old snapshot is dropped silently.
 * v3: the map became 3D, so every device lays its map out once more; older keys are removed.
 */

const SNAPSHOT_KEY = 'map.snapshot.v4';
/** The camera goes with the layout: an older camera points at the old places. */
const OLD_SNAPSHOT_KEYS = ['map.snapshot.v1', 'map.camera.v1', 'map.snapshot.v2', 'map.camera.v2', 'map.snapshot.v3', 'map.camera.v3'];
const CAMERA_KEY = 'map.camera.v4';
const SAVE_DELAY_MS = 1000;

/** Flags per page: 1 main, 2 the owner, 4 the assistant. */
type SnapNode = [id: string, name: string, type: string, flags: number, holder: OpinionHolder | null, tags?: string[]];
/** s / t are indexes into `nodes`. */
type SnapEdge = [id: string, s: number, t: number, relation: string];

type Snapshot = {
  v: 3;
  savedAt: string;
  nodes: SnapNode[];
  edges: SnapEdge[];
  x: number[];
  y: number[];
  z: number[];
  /** The outer shell of pages with no lines (radius, next slot). */
  loose: [r: number, next: number] | null;
};

export type CachedMap = { graph: MapGraph; x: Float32Array; y: Float32Array; z: Float32Array; loose: LooseSpiral | null };

export async function readSnapshot(): Promise<CachedMap | null> {
  for (const old of OLD_SNAPSHOT_KEYS) void kvDelete(old).catch(() => undefined);
  const raw = await kvGet<Snapshot>(SNAPSHOT_KEY);
  if (raw == null) return null;
  try {
    const map = fromSnapshot(raw);
    if (map) return map;
  } catch {
    // Falls through to dropping it.
  }
  await kvDelete(SNAPSHOT_KEY);
  return null;
}

function fromSnapshot(s: Snapshot): CachedMap | null {
  if (
    !s ||
    s.v !== 3 ||
    !Array.isArray(s.nodes) ||
    !Array.isArray(s.edges) ||
    !Array.isArray(s.x) ||
    !Array.isArray(s.y) ||
    !Array.isArray(s.z)
  ) {
    return null;
  }
  if (s.x.length !== s.nodes.length || s.y.length !== s.nodes.length || s.z.length !== s.nodes.length) return null;
  const nodes: RawNode[] = [];
  const pos = new Map<string, [number, number, number]>();
  for (let i = 0; i < s.nodes.length; i++) {
    const row = s.nodes[i];
    if (!Array.isArray(row) || typeof row[0] !== 'string' || typeof row[1] !== 'string' || typeof row[2] !== 'string') {
      return null;
    }
    const flags = Number(row[3]) | 0;
    const holder = row[4] === 'self' || row[4] === 'agent' ? row[4] : null;
    const tags = Array.isArray(row[5]) ? row[5].filter((x): x is string => typeof x === 'string') : [];
    nodes.push({ id: row[0], name: row[1], type: row[2], main: !!(flags & 1), is_self: !!(flags & 2), is_agent: !!(flags & 4), holder, tags });
    const px = Number(s.x[i]);
    const py = Number(s.y[i]);
    const pz = Number(s.z[i]);
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) return null;
    pos.set(row[0], [px, py, pz]);
  }
  const edges: RawEdge[] = [];
  for (const row of s.edges) {
    if (!Array.isArray(row) || typeof row[0] !== 'string') return null;
    const a = nodes[row[1]];
    const b = nodes[row[2]];
    if (!a || !b) return null;
    edges.push({ id: row[0], source: a.id, target: b.id, relation: String(row[3] ?? '') });
  }
  const graph = buildGraph(nodes, edges);
  const x = new Float32Array(graph.nodes.length);
  const y = new Float32Array(graph.nodes.length);
  const z = new Float32Array(graph.nodes.length);
  graph.nodes.forEach((n, i) => {
    const p = pos.get(n.id);
    if (p) {
      x[i] = p[0];
      y[i] = p[1];
      z[i] = p[2];
    }
  });
  let loose: LooseSpiral | null = null;
  if (Array.isArray(s.loose) && s.loose.length === 2 && s.loose.every((v) => typeof v === 'number' && Number.isFinite(v))) {
    loose = { r: s.loose[0], next: Math.max(0, Math.floor(s.loose[1])) };
  }
  return { graph, x, y, z, loose };
}

function toSnapshot(map: CachedMap): Snapshot {
  const { graph } = map;
  const round = (v: number) => Math.round(v * 10) / 10;
  return {
    v: 3,
    savedAt: new Date().toISOString(),
    nodes: graph.nodes.map((n) => [n.id, n.name, n.type, (n.main ? 1 : 0) | (n.is_self ? 2 : 0) | (n.is_agent ? 4 : 0), n.holder, [...n.tags]]),
    edges: graph.edges.map((e) => [e.id, e.s, e.t, e.relation]),
    x: Array.from(map.x, round),
    y: Array.from(map.y, round),
    z: Array.from(map.z, round),
    loose: map.loose ? [round(map.loose.r), map.loose.next] : null,
  };
}

let timer: ReturnType<typeof setTimeout> | null = null;

/** Save the map a second after the last change (later calls replace earlier ones). */
export function saveSnapshotSoon(map: CachedMap): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void kvSet(SNAPSHOT_KEY, toSnapshot(map));
  }, SAVE_DELAY_MS);
}

export async function readCamera(): Promise<MapCamera | null> {
  const c = await kvGet<MapCamera>(CAMERA_KEY);
  if (!c) return null;
  const v = [c.tx, c.ty, c.tz, c.dist, c.yaw, c.pitch];
  if (!v.every((n) => typeof n === 'number' && Number.isFinite(n)) || c.dist <= 0) return null;
  return { tx: c.tx, ty: c.ty, tz: c.tz, dist: c.dist, yaw: c.yaw, pitch: c.pitch };
}

export function saveCamera(camera: MapCamera): void {
  const r = (n: number, d = 10) => Math.round(n * d) / d;
  void kvSet(CAMERA_KEY, {
    tx: r(camera.tx),
    ty: r(camera.ty),
    tz: r(camera.tz),
    dist: r(camera.dist),
    yaw: r(camera.yaw, 1000),
    pitch: r(camera.pitch, 1000),
  });
}
