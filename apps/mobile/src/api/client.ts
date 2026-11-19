import { Platform } from 'react-native';
import { setAiUnavailable } from '@/src/lib/aiStatus';
import { setOffline } from '@/src/lib/network';
import { currentToken, getSession, renewAccount, SessionOffline } from '@/src/storage/session';
import { ApiError } from './errors';
import type { UploadFile } from './types';

/** Client timeouts from API.md. */
export const TIMEOUTS = { read: 15_000, ai: 90_000, upload: 120_000 } as const;

type Method = 'GET' | 'POST';

export type RequestOptions = {
  method?: Method;
  /** JSON body. */
  body?: unknown;
  /** Multipart body (POST /capture/file). Content-Type is left to fetch. */
  form?: FormData;
  query?: Record<string, string | number | boolean | (string | number)[] | undefined | null>;
  timeout?: number;
  /** An AI endpoint: a 503 marks the assistant as not set up, a 2xx clears it. */
  ai?: boolean;
  /** Override the stored server/token (Setup checks before saving). */
  server?: string;
  token?: string | null;
  /** Send no Authorization header (GET /health). */
  noAuth?: boolean;
  /** Do not run the global 401 handler (Setup handles its own 401). */
  skipAuthHandler?: boolean;
  signal?: AbortSignal;
};

let unauthorizedHandler: (() => void) | null = null;

/** Run the global 401 handler (for requests made outside request(), such as file downloads). */
export function notifyUnauthorized(): void {
  unauthorizedHandler?.();
}

/** The root layout registers this: clear the token and cache, go to Setup. */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

/** "https://x.example.com/" -> "https://x.example.com". */
export function normalizeServer(input: string): string {
  let url = input.trim().replace(/\/+$/, '');
  if (url && !/^https?:\/\//i.test(url)) url = 'https://' + url;
  return url;
}

function buildUrl(server: string, path: string, query?: RequestOptions['query']): string {
  const qs: string[] = [];
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null || value === '') continue;
      const values = Array.isArray(value) ? value : [value];
      for (const v of values) qs.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`);
    }
  }
  return `${server}${path}${qs.length ? `?${qs.join('&')}` : ''}`;
}

/** The Authorization header for the stored token ({} when signed out). */
export function authHeaders(): Record<string, string> {
  const { token } = getSession();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/** The same, renewing a sign-in first if it ran out (file downloads). */
export async function freshAuthHeaders(path: string): Promise<Record<string, string>> {
  const token = await tokenFor(path);
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/** currentToken(), reporting a failed renewal as "offline" rather than "signed out". */
async function tokenFor(path: string): Promise<string | null> {
  try {
    return await currentToken();
  } catch (err) {
    if (err instanceof SessionOffline) {
      setOffline(true);
      throw new ApiError({ status: 0, path, message: 'Network request failed' });
    }
    throw err;
  }
}

/** The URL of an entry's original file. Load it only with authHeaders() (never bare). */
export function fileUrl(entryId: string): string {
  const { server } = getSession();
  return `${server ?? ''}/entries/${encodeURIComponent(entryId)}/file`;
}

/** expo-image source for an entry's file, with the token. */
export function authImageSource(entryId: string) {
  return { uri: fileUrl(entryId), headers: authHeaders(), cacheKey: `entry-file-${entryId}` };
}

async function readDetail(res: Response): Promise<{ detail: string | null; raw: unknown }> {
  try {
    const body = (await res.json()) as { detail?: unknown };
    const raw = body?.detail;
    return { detail: typeof raw === 'string' ? raw : null, raw };
  } catch {
    return { detail: null, raw: undefined };
  }
}

/**
 * One request to the server. Resolves with the parsed JSON body; throws ApiError otherwise.
 * A 401 (unless skipAuthHandler) clears the token and sends the owner to Setup.
 */
export async function request<T>(path: string, opts: RequestOptions = {}, renewed = false): Promise<T> {
  const session = getSession();
  const server = opts.server ?? session.server;
  const token = opts.noAuth ? null : opts.token !== undefined ? opts.token : await tokenFor(path);
  if (!server) throw new ApiError({ status: 0, path, message: 'No server address set' });
  // Signed out: do not send a request that can only be refused. The root layout is already
  // on its way to Setup.
  if (!opts.noAuth && !token) throw new ApiError({ status: 401, path, message: 'Not signed in' });

  const headers: Record<string, string> = { Accept: 'application/json' };
  if (!opts.noAuth && token) headers.Authorization = `Bearer ${token}`;
  let body: BodyInit | undefined;
  if (opts.form) {
    body = opts.form;
  } else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }

  const controller = new AbortController();
  const timeoutMs = opts.timeout ?? TIMEOUTS.read;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const outer = opts.signal;
  const onOuterAbort = () => controller.abort();
  outer?.addEventListener('abort', onOuterAbort);

  let res: Response;
  try {
    res = await fetch(buildUrl(server, path, opts.query), {
      method: opts.method ?? 'GET',
      headers,
      body,
      signal: controller.signal,
    });
  } catch (err) {
    if (outer?.aborted) throw err; // the caller cancelled (react-query): not a network problem
    // A slow AI answer or upload that ran out of time says nothing about the connection; only a
    // failed or timed-out quick read does.
    if (!timedOut || timeoutMs <= TIMEOUTS.read) setOffline(true);
    throw new ApiError({ status: 0, path, timedOut, message: timedOut ? 'Timed out' : 'Network request failed' });
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', onOuterAbort);
  }
  setOffline(false);

  if (res.ok) {
    if (opts.ai) setAiUnavailable(false);
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  const { detail, raw } = await readDetail(res);
  if (opts.ai && res.status === 503) setAiUnavailable(true);
  if (res.status === 422 && detail === null) {
    // A validation array means the app sent the wrong shape. Never shown; logged.
    console.warn(`[api] ${opts.method ?? 'GET'} ${path} rejected`, raw);
  }
  if (res.status === 401 && !opts.skipAuthHandler && !opts.noAuth) {
    // A sign-in's token can be refused just as it runs out (or the phone's clock is off): renew
    // once and try again before signing the owner out. A token that was already replaced by a
    // newer sign-in says nothing about the current one.
    if (opts.token === undefined && !renewed && token) {
      const next = await renewAccount(token).catch(() => null);
      if (next) return request<T>(path, opts, true);
      if (getSession().token && getSession().token !== token) throw new ApiError({ status: 401, detail, rawDetail: raw, path });
    }
    unauthorizedHandler?.();
  }
  throw new ApiError({ status: res.status, detail, rawDetail: raw, path });
}

/** Build the multipart form for POST /capture/file (field "file"). */
export async function uploadForm(file: UploadFile): Promise<FormData> {
  const form = new FormData();
  if (Platform.OS === 'web') {
    const blob = file.file ?? (await (await fetch(file.uri)).blob());
    form.append('file', blob, file.name);
  } else {
    // React Native's FormData takes this object shape for a local file.
    form.append('file', { uri: file.uri, name: file.name, type: file.type } as unknown as Blob);
  }
  return form;
}

/**
 * Fetch a file with the token and return a blob URL (web) for <img>/<iframe>.
 * The caller revokes it with URL.revokeObjectURL when done.
 */
export async function fetchFileObjectUrl(entryId: string, signal?: AbortSignal): Promise<string> {
  const path = `/entries/${entryId}/file`;
  // Our own timeout, so a hung download ends in an error instead of Loading forever.
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, TIMEOUTS.upload);
  const onOuterAbort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  signal?.addEventListener('abort', onOuterAbort);
  try {
    let res: Response;
    try {
      res = await fetch(fileUrl(entryId), { headers: await freshAuthHeaders(path), signal: controller.signal });
    } catch (err) {
      // The screen closed while loading: not a network problem.
      if (signal?.aborted) throw err;
      if (!timedOut) setOffline(true);
      throw new ApiError({ status: 0, path, timedOut, message: timedOut ? 'Timed out' : 'Network request failed' });
    }
    setOffline(false);
    if (!res.ok) {
      const { detail, raw } = await readDetail(res);
      if (res.status === 401) unauthorizedHandler?.();
      throw new ApiError({ status: res.status, detail, rawDetail: raw, path });
    }
    return URL.createObjectURL(await res.blob());
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onOuterAbort);
  }
}
