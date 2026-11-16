import { request, TIMEOUTS, uploadForm } from './client';
import type {
  AgentLogOut,
  AskIn,
  AskOut,
  CaptureIn,
  EntryDetail,
  EntryOut,
  GraphOut,
  GraphParams,
  GroupsOut,
  SuggestionKind,
  SuggestionOut,
  SuggestionStatus,
  SuggestMode,
  TagCount,
  TagPage,
  ThingProfile,
  ThingsParams,
  ThingSummary,
  UploadFile,
} from './types';

/**
 * One plain function per endpoint in docs/app/API.md. Screens use the hooks in ./hooks;
 * these are for the rare case that needs a one-off call (e.g. finding a new idea's page).
 * POST /things/merge and POST /tags/merge are deliberately missing: the app never calls them.
 */
const enc = encodeURIComponent;

export const api = {
  health: (server?: string) =>
    request<{ status: string; ai?: boolean }>('/health', { noAuth: true, server, skipAuthHandler: true }),

  capture: (body: CaptureIn) => request<EntryOut>('/capture', { method: 'POST', body }),

  captureFile: async (file: UploadFile) =>
    request<EntryOut>('/capture/file', { method: 'POST', form: await uploadForm(file), timeout: TIMEOUTS.upload }),

  entries: (params: { limit?: number; offset?: number } = {}) =>
    request<EntryDetail[]>('/entries', { query: params }),

  entry: (id: string) => request<EntryDetail>(`/entries/${enc(id)}`),

  retryEntries: () => request<{ requeued: number }>('/entries/retry', { method: 'POST' }),


  agentLog: (limit = 50) => request<AgentLogOut[]>('/agent/log', { query: { limit } }),

  tidy: () => request<string[]>('/agent/tidy', { method: 'POST', ai: true, timeout: TIMEOUTS.ai }),

  ask: (body: AskIn) => request<AskOut>('/ask', { method: 'POST', body, ai: true, timeout: TIMEOUTS.ai }),

  things: (params: ThingsParams = {}) =>
    request<ThingSummary[]>('/things', {
      query: { ...params, main: params.main === undefined ? undefined : String(params.main) },
    }),

  thing: (id: string) => request<ThingProfile>(`/things/${enc(id)}`),

  suggestFromThing: (id: string, mode: SuggestMode) =>
    request<SuggestionOut[]>(`/things/${enc(id)}/suggest`, {
      method: 'POST',
      body: { mode },
      ai: true,
      timeout: TIMEOUTS.ai,
    }),

  tags: () => request<TagCount[]>('/tags'),

  tag: (name: string) => request<TagPage>(`/tags/${enc(name)}`),

  graph: (params: GraphParams = {}) =>
    request<GraphOut>('/graph', { query: { tags: params.tags, types: params.types, limit: params.limit } }),

  /** The map around one page: up to `depth` steps out (1-3), closest `limit` pages. */
  graphAround: (id: string, opts: { depth?: number; limit?: number } = {}) =>
    request<GraphOut>(`/graph/around/${enc(id)}`, { query: { depth: opts.depth, limit: opts.limit } }),

  /** The zoomed-out overview: clusters of pages and the lines between them. */
  graphGroups: () => request<GroupsOut>('/graph/groups'),

  /** One overview group's pages as a map. */
  graphGroup: (groupId: string, limit?: number) =>
    request<GraphOut>(`/graph/groups/${enc(groupId)}`, { query: { limit } }),

  suggestions: (status: SuggestionStatus = 'pending', opts: { kind?: SuggestionKind; limit?: number } = {}) =>
    request<SuggestionOut[]>('/suggestions', { query: { status, kind: opts.kind, limit: opts.limit } }),

  acceptSuggestion: (id: string) =>
    request<SuggestionOut>(`/suggestions/${enc(id)}/accept`, { method: 'POST', ai: true, timeout: TIMEOUTS.ai }),

  dismissSuggestion: (id: string) => request<SuggestionOut>(`/suggestions/${enc(id)}/dismiss`, { method: 'POST' }),

  saveSuggestion: (id: string) => request<SuggestionOut>(`/suggestions/${enc(id)}/save`, { method: 'POST' }),

  runSuggestions: () =>
    request<SuggestionOut[]>('/suggestions/run', { method: 'POST', ai: true, timeout: TIMEOUTS.ai }),
};
