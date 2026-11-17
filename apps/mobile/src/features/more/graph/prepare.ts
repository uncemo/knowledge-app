import type { GraphOut, OpinionHolder } from '@/src/api/types';
import { isDay } from '@/src/lib/kinds';
import { displayName } from '@/src/lib/text';
import { nodeRadius, tierOf, type MapEdge, type MapGraph, type MapNode } from './mapTypes';

/**
 * GraphOut -> MapGraph (MAP.md 8 "Prepare"): days and their lines dropped, self loops and lines to
 * missing pages dropped, then kind, tier, degree, radius, label, rank, index, adjacency and a
 * signature. Also the local "Find a page" search over the loaded map.
 */

/** What the map needs of one page; the shape both the server answer and the device cache give. */
export type RawNode = {
  id: string;
  name: string;
  type: string;
  main: boolean;
  is_self: boolean;
  is_agent: boolean;
  holder: OpinionHolder | null;
  /** Its tags ("friends/school"); islands are named after one their pages share. */
  tags: readonly string[];
};

/** One line by page ids. */
export type RawEdge = { id: string; source: string; target: string; relation: string };

const LABEL_CHARS = 22;

/** The full name, for the peek card, search and screen readers. The assistant is "Assistant". */
export function fullName(n: { name: string; type: string; is_agent: boolean }): string {
  return n.is_agent ? 'Assistant' : displayName(n);
}

/** The short name drawn on the map: "You" for the owner, cut at 22 characters. */
export function mapLabel(n: { name: string; type: string; is_agent: boolean; is_self: boolean }): string {
  if (n.is_self) return 'You';
  const name = fullName(n);
  return name.length > LABEL_CHARS ? `${name.slice(0, LABEL_CHARS - 1).trimEnd()}…` : name;
}

/** The server answer as plain pages and lines (days still in; buildGraph drops them). */
export function rawFromGraphOut(out: GraphOut): { nodes: RawNode[]; edges: RawEdge[] } {
  return {
    nodes: out.nodes.map((n) => ({
      id: n.id,
      name: n.name,
      type: n.type,
      main: n.main,
      is_self: n.is_self,
      is_agent: !!n.is_agent || n.type === 'agent',
      holder: n.holder ?? null,
      tags: n.tags ?? [],
    })),
    edges: out.edges.map((e) => ({ id: e.id, source: e.source, target: e.target, relation: e.relation })),
  };
}

export function prepareGraph(out: GraphOut): MapGraph {
  const raw = rawFromGraphOut(out);
  return buildGraph(raw.nodes, raw.edges);
}

export function buildGraph(rawNodes: readonly RawNode[], rawEdges: readonly RawEdge[]): MapGraph {
  const index = new Map<string, number>();
  const nodes: MapNode[] = [];
  for (const n of rawNodes) {
    if (isDay(n.type) || index.has(n.id)) continue;
    index.set(n.id, nodes.length);
    const tier = tierOf(n);
    nodes.push({
      id: n.id,
      name: n.name,
      label: mapLabel(n),
      type: n.type,
      kind: n.is_agent ? 'agent' : n.type,
      main: n.main,
      is_self: n.is_self,
      is_agent: n.is_agent,
      holder: n.holder,
      tags: n.tags,
      degree: 0,
      tier,
      r: 0,
      rank: 0,
    });
  }

  const edges: MapEdge[] = [];
  const seenEdge = new Set<string>();
  for (const e of rawEdges) {
    const s = index.get(e.source);
    const t = index.get(e.target);
    if (s === undefined || t === undefined || s === t || seenEdge.has(e.id)) continue;
    seenEdge.add(e.id);
    edges.push({ id: e.id, s, t, relation: e.relation, tier: Math.max(nodes[s].tier, nodes[t].tier) as 0 | 1 });
    nodes[s].degree += 1;
    nodes[t].degree += 1;
  }

  const adj: number[][] = nodes.map(() => []);
  edges.forEach((e, i) => {
    adj[e.s].push(i);
    adj[e.t].push(i);
  });

  let selfIndex = -1;
  nodes.forEach((n, i) => {
    n.r = nodeRadius(n, n.degree);
    if (n.is_self && selfIndex < 0) selfIndex = i;
  });

  // Label priority: the owner, then main pages by lines, then the rest by lines; ties by name, id.
  const order = nodes.map((_, i) => i);
  order.sort((a, b) => {
    const A = nodes[a];
    const B = nodes[b];
    if (A.is_self !== B.is_self) return A.is_self ? -1 : 1;
    if (A.tier !== B.tier) return A.tier - B.tier;
    if (A.degree !== B.degree) return B.degree - A.degree;
    if (A.label !== B.label) return A.label < B.label ? -1 : 1;
    return A.id < B.id ? -1 : A.id > B.id ? 1 : 0;
  });
  order.forEach((i, rank) => {
    nodes[i].rank = rank;
  });

  return { nodes, edges, index, adj, selfIndex, signature: signatureOf(nodes, edges) };
}

/** Changes whenever the set of pages or lines changes (sorted ids, so order does not matter). */
function signatureOf(nodes: readonly MapNode[], edges: readonly MapEdge[]): string {
  const ids = nodes.map((n) => n.id).sort();
  const eids = edges.map((e) => e.id).sort();
  let h1 = 5381;
  let h2 = 52711;
  const feed = (s: string) => {
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h1 = ((h1 << 5) + h1 + c) | 0;
      h2 = ((h2 << 5) + h2) ^ c;
    }
    h1 = ((h1 << 5) + h1 + 44) | 0;
    h2 = ((h2 << 5) + h2) ^ 44;
  };
  for (const id of ids) feed(id);
  feed('|');
  for (const id of eids) feed(id);
  return `${nodes.length}.${edges.length}.${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}`;
}

/** True when two graphs draw the same: same pages, lines, names and kinds, in the same order. */
export function sameGraph(a: MapGraph, b: MapGraph): boolean {
  if (a === b) return true;
  if (a.signature !== b.signature || a.nodes.length !== b.nodes.length || a.edges.length !== b.edges.length) return false;
  for (let i = 0; i < a.nodes.length; i++) {
    const A = a.nodes[i];
    const B = b.nodes[i];
    if (A.id !== B.id || A.name !== B.name || A.type !== B.type || A.main !== B.main) return false;
    if (A.is_self !== B.is_self || A.is_agent !== B.is_agent || A.holder !== B.holder) return false;
    if (A.tags.join('\n') !== B.tags.join('\n')) return false;
  }
  for (let i = 0; i < a.edges.length; i++) {
    const A = a.edges[i];
    const B = b.edges[i];
    if (A.id !== B.id || A.s !== B.s || A.t !== B.t || A.relation !== B.relation) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------------------------
// Find a page (MAP.md 7): local, instant, case and accent insensitive.
// ---------------------------------------------------------------------------------------------

/** Lower case, accents removed, "&" and spaces kept. */
export function fold(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/** Folded full names, index-aligned with graph.nodes. Build once per graph. */
export function searchIndex(graph: MapGraph): string[] {
  return graph.nodes.map((n) => fold(fullName(n)));
}

/**
 * Pages whose name matches: starts with the query first, then a word starting with it, then
 * containing it; ties by lines (most first), then name.
 */
export function searchPages(graph: MapGraph, folded: readonly string[], query: string, limit = 8): MapNode[] {
  const q = fold(query.trim());
  if (!q) return [];
  const hits: { i: number; score: number }[] = [];
  for (let i = 0; i < folded.length; i++) {
    const name = folded[i];
    const at = name.indexOf(q);
    if (at < 0) continue;
    let score = 2;
    if (at === 0) score = 0;
    else if (isWordStart(name, q)) score = 1;
    hits.push({ i, score });
  }
  hits.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    const A = graph.nodes[a.i];
    const B = graph.nodes[b.i];
    if (A.degree !== B.degree) return B.degree - A.degree;
    return folded[a.i] < folded[b.i] ? -1 : folded[a.i] > folded[b.i] ? 1 : 0;
  });
  return hits.slice(0, limit).map((h) => graph.nodes[h.i]);
}

function isWordStart(name: string, q: string): boolean {
  let at = name.indexOf(q, 1);
  while (at > 0) {
    if (!/[\p{L}\p{N}]/u.test(name[at - 1])) return true;
    at = name.indexOf(q, at + 1);
  }
  return false;
}
