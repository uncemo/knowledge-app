import { useEffect, useRef, useState } from 'react';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import { useIsFocused } from 'expo-router';
import { useSession } from '@/src/storage/session';
import { api } from './endpoints';
import { isApiError } from './errors';
import type {
  AskIn,
  CaptureIn,
  EntryDetail,
  GraphParams,
  SuggestionKind,
  SuggestionOut,
  SuggestionStatus,
  SuggestMode,
  ThingsParams,
  UploadFile,
} from './types';

/** Query keys from API.md. Invalidate by prefix, e.g. { queryKey: keys.things() }. */
export const keys = {
  health: (server?: string | null) => ['health', server ?? null] as const,
  entries: () => ['entries'] as const,
  entry: (id: string) => ['entry', id] as const,
  things: (params?: ThingsParams) => (params ? (['things', params] as const) : (['things'] as const)),
  thingsInfinite: (params: Omit<ThingsParams, 'offset' | 'limit'>, pageSize: number) =>
    ['things', 'infinite', params, pageSize] as const,
  thing: (id: string) => ['thing', id] as const,
  tags: () => ['tags'] as const,
  tag: (name: string) => ['tag', name] as const,
  graph: (tags: string[] = [], types: string[] = []) => ['graph', tags, types] as const,
  suggestions: (status?: SuggestionStatus, opts?: { kind?: SuggestionKind; limit?: number }) =>
    status ? (['suggestions', status, opts ?? {}] as const) : (['suggestions'] as const),
  agentLog: () => ['agentLog'] as const,
};

/**
 * After any write the server confirmed: refresh everything except the single-entry polls
 * (API.md: "Simplest correct rule"). A page that was merged or deleted then shows its 404 state.
 *
 * The map (`['graph']`, ~7 MB on a big account, ~0.5 s of parsing and preparing on the JS thread)
 * is only marked stale, not fetched now: `useGraph` fetches it the next time the Map tab is shown.
 * `keepGraph` leaves it alone (writes that cannot change pages or lines, e.g. dismissing a suggestion).
 */
export function invalidateAfterWrite(
  qc: QueryClient,
  opts: { keepSuggestions?: boolean; keepGraph?: boolean } = {},
) {
  const rest = qc.invalidateQueries({
    predicate: (q) => {
      const head = q.queryKey[0];
      if (head === 'entry' || head === 'health' || head === 'graph') return false;
      if (opts.keepSuggestions && head === 'suggestions') return false;
      return true;
    },
  });
  const graph = opts.keepGraph ? Promise.resolve() : qc.invalidateQueries({ queryKey: ['graph'], refetchType: 'none' });
  return Promise.all([rest, graph]).then(() => undefined);
}

/** Refresh the suggestion lists and the tab badge. */
export function invalidateSuggestions(qc: QueryClient) {
  return qc.invalidateQueries({ queryKey: keys.suggestions() });
}

/** Do not retry what will not change by retrying. */
function shouldRetry(failureCount: number, error: unknown): boolean {
  if (isApiError(error) && error.status >= 400 && error.status < 500) return false;
  if (isApiError(error) && error.status === 503) return false;
  return failureCount < 1;
}

export const queryDefaults = {
  staleTime: 30_000,
  retry: shouldRetry,
};

// ---------------------------------------------------------------- reads

/** GET /health for a server (default: the stored one). Settings uses it for "Status". */
export function useHealth(server?: string | null) {
  return useQuery({
    queryKey: keys.health(server),
    queryFn: () => api.health(server ?? undefined),
    enabled: server !== null,
    retry: false,
  });
}

export const ENTRIES_PAGE = 30;

/** The feed, newest first, 30 a page. `fetchNextPage` on end reached. */
export function useEntries() {
  return useInfiniteQuery({
    queryKey: keys.entries(),
    queryFn: ({ pageParam }) => api.entries({ limit: ENTRIES_PAGE, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (last, all) => (last.length < ENTRIES_PAGE ? undefined : all.length * ENTRIES_PAGE),
  });
}

const POLL_FAST_MS = 2_000;
const POLL_SLOW_MS = 10_000;
const POLL_FAST_FOR_MS = 30_000;
const POLL_MAX_MS = 5 * 60_000;

function isSettled(entry: EntryDetail | undefined): boolean {
  return entry?.status === 'done' || entry?.status === 'failed';
}

/**
 * One entry. With `poll`, it is re-read every 2 s for 30 s, then every 10 s, and stops at
 * done/failed, while the screen is not focused, or after 5 minutes (API.md, DESIGN.md rule 18).
 * When it reaches done/failed, everything that may have changed is refreshed.
 * Call `restartPolling()` after a retry.
 */
export function useEntry(id: string | undefined, opts: { poll?: boolean } = {}) {
  const qc = useQueryClient();
  const focused = useIsFocused();
  const [startedAt, setStartedAt] = useState(() => Date.now());
  const query = useQuery({
    queryKey: keys.entry(id ?? ''),
    queryFn: () => api.entry(id!),
    enabled: !!id,
    refetchInterval: (q) => {
      if (!opts.poll || !focused) return false;
      if (isSettled(q.state.data)) return false;
      // Gone (404) or a request the app got wrong: stop. Network trouble: keep trying.
      const err = q.state.error;
      if (isApiError(err) && err.status >= 400 && err.status < 500) return false;
      const elapsed = Date.now() - startedAt;
      if (elapsed > POLL_MAX_MS) return false;
      return elapsed < POLL_FAST_FOR_MS ? POLL_FAST_MS : POLL_SLOW_MS;
    },
  });

  const status = query.data?.status;
  const prev = useRef(status);
  useEffect(() => {
    const was = prev.current;
    prev.current = status;
    if (was && was !== status && (status === 'done' || status === 'failed')) {
      void invalidateAfterWrite(qc);
    }
  }, [status, qc]);

  const restartPolling = () => {
    setStartedAt(Date.now());
    void query.refetch();
  };
  return { ...query, restartPolling };
}

/** Lists and search. Use `useThingsInfinite` for long lists. */
export function useThings(params: ThingsParams = {}, opts: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: keys.things(params),
    queryFn: () => api.things(params),
    enabled: opts.enabled ?? true,
  });
}

export function useThingsInfinite(
  params: Omit<ThingsParams, 'offset' | 'limit'>,
  pageSize = 50,
  opts: { enabled?: boolean } = {},
) {
  return useInfiniteQuery({
    queryKey: keys.thingsInfinite(params, pageSize),
    queryFn: ({ pageParam }) => api.things({ ...params, limit: pageSize, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (last, all) => (last.length < pageSize ? undefined : all.length * pageSize),
    enabled: opts.enabled ?? true,
  });
}

export function useThing(id: string | undefined) {
  return useQuery({ queryKey: keys.thing(id ?? ''), queryFn: () => api.thing(id!), enabled: !!id });
}

export function useTags() {
  return useQuery({ queryKey: keys.tags(), queryFn: api.tags });
}

export function useTag(name: string | undefined) {
  return useQuery({ queryKey: keys.tag(name ?? ''), queryFn: () => api.tag(name!), enabled: !!name });
}

export const GRAPH_LIMIT = 5000;

/** The map is big: fresh for a few minutes, and refreshed only when it is shown. */
const GRAPH_STALE_MS = 5 * 60_000;

/**
 * The whole map (MAP.md). Fetched and watched only while the screen using it is focused (the Map
 * tab stays mounted behind the others): no refetch, and no re-render with a new 7 MB answer, while
 * it is hidden; on coming back, a map older than GRAPH_STALE_MS or marked stale by a write is
 * fetched again. `opts.active` overrides the focus check.
 */
export function useGraph(params: GraphParams = {}, opts: { active?: boolean } = {}) {
  const focused = useIsFocused();
  const active = opts.active ?? focused;
  const tags = [...(params.tags ?? [])].sort();
  const types = [...(params.types ?? [])].sort();
  return useQuery({
    queryKey: keys.graph(tags, types),
    queryFn: () => api.graph({ tags, types, limit: params.limit ?? GRAPH_LIMIT }),
    staleTime: GRAPH_STALE_MS,
    enabled: active,
    subscribed: active,
  });
}

export function useSuggestions(
  status: SuggestionStatus = 'pending',
  opts: { kind?: SuggestionKind; limit?: number } = {},
) {
  return useQuery({
    queryKey: keys.suggestions(status, opts),
    queryFn: () => api.suggestions(status, opts),
  });
}

/** The number for the Suggestions tab badge ("99+" above 99, hidden at 0). */
export function usePendingCount(): number {
  const { token } = useSession();
  const { data } = useQuery({
    queryKey: keys.suggestions('pending', { limit: 200 }),
    queryFn: () => api.suggestions('pending', { limit: 200 }),
    enabled: !!token,
  });
  return token ? (data?.length ?? 0) : 0;
}

export function useAgentLog(limit = 50) {
  return useQuery({ queryKey: [...keys.agentLog(), limit], queryFn: () => api.agentLog(limit) });
}

// ---------------------------------------------------------------- writes

/** POST /capture with { text } or { url }. Refreshes the feed on 202. */
export function useCapture() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CaptureIn) => api.capture(body),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.entries() }),
  });
}

/** POST /capture/file. Photos must already be JPEG (see DESIGN.md 4.1). */
export function useCaptureFile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (file: UploadFile) => api.captureFile(file),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.entries() }),
  });
}

/** POST /entries/retry: every failed note goes back in the queue. */
export function useRetryEntries() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.retryEntries,
    onSuccess: () => invalidateAfterWrite(qc),
  });
}

/** POST /ask. Changes nothing on the server. */
export function useAsk() {
  return useMutation({ mutationFn: (body: AskIn) => api.ask(body) });
}

/** POST /agent/tidy. */
export function useTidy() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.tidy,
    onSuccess: () => invalidateAfterWrite(qc),
  });
}

/** POST /things/{id}/suggest: "Ideas from this" / "Who's relevant". */
export function useSuggestFromThing(id: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (mode: SuggestMode) => api.suggestFromThing(id!, mode),
    onSuccess: () => invalidateSuggestions(qc),
  });
}

/** POST /suggestions/run. */
export function useRunSuggestions() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.runSuggestions,
    onSuccess: () => invalidateSuggestions(qc),
  });
}

export type Decision = 'accept' | 'dismiss' | 'save';

/**
 * Accept, dismiss or save one suggestion. Never optimistic (DESIGN.md rule 4).
 * On 200 it refreshes everything except the suggestion lists; pass `refreshList: true`
 * (or call invalidateSuggestions yourself once the "Accepted." line has shown) to refresh those.
 */
export function useDecideSuggestion() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: Decision; refreshList?: boolean }) =>
      decision === 'accept'
        ? api.acceptSuggestion(id)
        : decision === 'dismiss'
          ? api.dismissSuggestion(id)
          : api.saveSuggestion(id),
    onSuccess: (_out: SuggestionOut, vars) => {
      // Only accepting adds pages or lines to the map.
      void invalidateAfterWrite(qc, { keepSuggestions: true, keepGraph: vars.decision !== 'accept' });
      if (vars.refreshList) void invalidateSuggestions(qc);
    },
  });
}
