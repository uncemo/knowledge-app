import { kindOf } from '@/src/lib/kinds';
import type { MapGraph, MapNode } from './mapTypes';

export { fullName } from './prepare';

/** "Person · You", "Opinion · Yours", "Assistant". */
export function kindLine(n: MapNode, label: string): string {
  if (n.is_agent) return 'Assistant';
  const whose = n.type === 'opinion' ? (n.holder === 'self' ? 'Yours' : n.holder === 'agent' ? "Assistant's" : null) : null;
  return [label, n.is_self ? 'You' : null, whose].filter(Boolean).join(' · ');
}

/**
 * "4 people · 2 ideas" from the lines on the map of the page at `index`. An opinion's own
 * "thinks" line is left out: whose it is is already said by the kind line.
 */
export function peekCounts(graph: MapGraph, index: number): string {
  const counts = new Map<string, number>();
  const self = graph.nodes[index];
  for (const ei of graph.adj[index] ?? []) {
    const e = graph.edges[ei];
    const other = graph.nodes[e.s === index ? e.t : e.s];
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
