import { useSyncExternalStore } from 'react';
import { secureDelete, secureGet, secureSet } from './secure';

/**
 * Who the app talks to: the server address and the token. Loaded once at launch, then kept
 * in memory so every request can read it synchronously.
 */
export type SessionState = {
  /** False until the stored values have been read. */
  loaded: boolean;
  /** No trailing slash. Kept after sign out and after a 401. */
  server: string | null;
  token: string | null;
  /** Set when a request was refused (401); Setup shows "Your token wasn't accepted." */
  tokenRejected: boolean;
};

const SERVER_KEY = 'knowledge.server';
const TOKEN_KEY = 'knowledge.token';

let state: SessionState = { loaded: false, server: null, token: null, tokenRejected: false };
const listeners = new Set<() => void>();
const signOutListeners = new Set<() => void>();

function set(next: Partial<SessionState>) {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
}

export function getSession(): SessionState {
  return state;
}

export function subscribeSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSession(): SessionState {
  return useSyncExternalStore(subscribeSession, getSession, getSession);
}

let loading: Promise<void> | null = null;

/** Read the stored address and token. Safe to call more than once. */
export function loadSession(): Promise<void> {
  if (!loading) {
    loading = (async () => {
      const [server, token] = await Promise.all([secureGet(SERVER_KEY), secureGet(TOKEN_KEY)]);
      set({ loaded: true, server: server || null, token: token || null });
    })();
  }
  return loading;
}

/** After Setup checked both: remember them. */
export async function saveCredentials(server: string, token: string): Promise<void> {
  await Promise.all([secureSet(SERVER_KEY, server), secureSet(TOKEN_KEY, token)]);
  set({ server, token, tokenRejected: false });
}

/** A 401 anywhere: forget the token, keep the address, tell Setup why. */
export async function rejectToken(): Promise<void> {
  if (!state.token) return;
  set({ token: null, tokenRejected: true });
  emitSignOut();
  await secureDelete(TOKEN_KEY);
}

/** Sign out from Settings: forget the token, keep the address. */
export async function signOut(): Promise<void> {
  set({ token: null, tokenRejected: false });
  emitSignOut();
  await secureDelete(TOKEN_KEY);
}

function emitSignOut() {
  signOutListeners.forEach((l) => l());
}

/**
 * Called whenever the token is dropped (sign out or 401). The root layout clears the query
 * cache here; Home and Ask clear their in-memory conversation. Drafts on disk are kept.
 */
export function onSignOut(listener: () => void): () => void {
  signOutListeners.add(listener);
  return () => signOutListeners.delete(listener);
}
