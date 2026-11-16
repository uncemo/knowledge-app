import { kindOf } from '@/src/lib/kinds';
import { displayName } from '@/src/lib/text';
import type { MapData, MapNode } from './layout';

/** A focused bubble: its index, its direct neighbours and the lines to them. */
export type Focus = {
  index: number;
  /** Neighbour indexes (not the focused one). */
  neighbours: number[];
  /** Indexes into data.edges. */
  edges: number[];
};

/** Lines per node, built once per data set so focusing is O(degree). */
export function adjacency(data: MapData): number[][] {
  const adj: number[][] = data.nodes.map(() => []);
  data.edges.forEach((e, i) => {
    adj[e.s].push(i);
    adj[e.t].push(i);
  });
  return adj;
}

export function focusOf(data: MapData, adj: number[][], id: string | null): Focus | null {
  if (!id) return null;
  const index = data.nodes.findIndex((n) => n.id === id);
  if (index < 0) return null;
  const seen = new Set<number>();
  for (const ei of adj[index]) {
    const e = data.edges[ei];
    seen.add(e.s === index ? e.t : e.s);
  }
  return { index, neighbours: [...seen], edges: adj[index] };
}

const LABEL_CHARS = 22;

/** The short name on the map: dates rewritten, the assistant always "Assistant", cut at 22. */
export function mapLabel(n: MapNode): string {
  const name = n.is_agent ? 'Assistant' : displayName(n);
  return name.length > LABEL_CHARS ? `${name.slice(0, LABEL_CHARS - 1).trimEnd()}…` : name;
}

/** The full name, for the peek card and screen readers. */
export function fullName(n: MapNode): string {
  return n.is_agent ? 'Assistant' : displayName(n);
}

/** "Person · You", "Opinion · Yours", "Assistant". */
export function kindLine(n: MapNode, label: string): string {
  if (n.is_agent) return 'Assistant';
  const whose = n.type === 'opinion' ? (n.holder === 'self' ? 'Yours' : n.holder === 'agent' ? "Assistant's" : null) : null;
  return [label, n.is_self ? 'You' : null, whose].filter(Boolean).join(' · ');
}

/**
 * "4 people · 2 ideas" from the lines on the map. An opinion's own "thinks" line is left out:
 * whose it is is already said by the kind line.
 */
export function peekCounts(data: MapData, focus: Focus): string {
  const counts = new Map<string, number>();
  const self = data.nodes[focus.index];
  for (const ei of focus.edges) {
    const e = data.edges[ei];
    const other = data.nodes[e.s === focus.index ? e.t : e.s];
    if (self.type === 'opinion' && e.relation === 'thinks' && (other.is_self || other.is_agent)) continue;
    const key = other.is_agent ? 'agent' : other.type;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  if (!counts.size) return 'No lines on the map yet';
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([type, n]) => {
      const k = kindOf(type);
      return `${n} ${(n === 1 ? k.label : k.plural).toLowerCase()}`;
    })
    .join(' · ');
}
