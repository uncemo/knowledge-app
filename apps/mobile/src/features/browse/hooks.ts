import { useMemo } from 'react';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { api } from '@/src/api/endpoints';
import { GRAPH_LIMIT, keys } from '@/src/api/hooks';
import type { ThingProfile, ThingsParams } from '@/src/api/types';
import { isDay } from '@/src/lib/kinds';
import { holderFromLines, holderLabel, type Holder } from './logic';

/**
 * Browse results: same query key as the foundation's useThingsInfinite, but keeps showing the
 * previous results while a new search or filter loads (no skeleton flash on every keystroke).
 */
export function useBrowseList(params: Omit<ThingsParams, 'offset' | 'limit'>, pageSize: number) {
  return useInfiniteQuery({
    queryKey: keys.thingsInfinite(params, pageSize),
    queryFn: ({ pageParam }) => api.things({ ...params, limit: pageSize, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (last, all) => (last.length < pageSize ? undefined : all.length * pageSize),
    // Only while the search text changes; a new filter starts from its skeleton.
    placeholderData: (prev, prevQuery) => {
      const p = prevQuery?.queryKey[2] as ThingsParams | undefined;
      return p && p.type === params.type && p.main === params.main ? prev : undefined;
    },
  });
}

/** "Also found" under an All main search: attached matches. */
export function useAlsoFound(q: string, limit: number, enabled: boolean) {
  const params: ThingsParams = { main: false, q, limit };
  return useQuery({
    queryKey: keys.things(params),
    queryFn: () => api.things(params),
    enabled,
    placeholderData: keepPreviousData,
  });
}

const DATED_TYPES = ['day', 'event', 'talk'];

/**
 * Dates for events and talks in Browse rows. ThingSummary has no date, so read the "on" lines
 * between events/talks and days from GET /graph (one request, same key as the Map's cache).
 */
export function useDatesOf(enabled: boolean): Map<string, string> {
  const types = [...DATED_TYPES].sort();
  const { data } = useQuery({
    queryKey: keys.graph([], types),
    queryFn: () => api.graph({ tags: [], types, limit: GRAPH_LIMIT }),
    enabled,
    staleTime: 60_000,
  });
  return useMemo(() => {
    const map = new Map<string, string>();
    if (!data) return map;
    const dayName = new Map(data.nodes.filter((n) => isDay(n.type)).map((n) => [n.id, n.name]));
    for (const e of data.edges) {
      if (e.relation !== 'on') continue;
      const a = dayName.get(e.target);
      const b = dayName.get(e.source);
      if (a && !map.has(e.source)) map.set(e.source, a);
      else if (b && !map.has(e.target)) map.set(e.target, b);
    }
    return map;
  }, [data]);
}

/** Whose each opinion on this page is ("Yours" / "Assistant's", rule 11). The server says so. */
export function useOpinionHolders(profile: ThingProfile | undefined): Map<string, Holder> {
  return useMemo(() => {
    const map = new Map<string, Holder>();
    for (const o of profile?.opinions ?? []) {
      const h = holderLabel(o.holder) ?? holderFromLines(o.id, profile?.lines ?? []);
      if (h) map.set(o.id, h);
    }
    return map;
  }, [profile]);
}
