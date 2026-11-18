import { useSyncExternalStore } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase } from '@/src/auth/supabase';
import { secureDelete, secureGet, secureSet } from './secure';

/** Built into store builds: the owner's server. */
export const BUILT_IN_SERVER = process.env.EXPO_PUBLIC_SERVER_URL?.trim().replace(/\/+$/, '') || '';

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
  /**
   * How the token was got: pasted by hand ('token'), or a sign-in with Apple, Google or email
   * ('account', the token is that sign-in's access token and renews itself).
   */
  via: 'token' | 'account' | null;
  /** The signed-in address (via 'account'). */
  account: string | null;
  /** Set when a request was refused (401); Setup shows "Your token wasn't accepted." */
  tokenRejected: boolean;
};

const SERVER_KEY = 'knowledge.server';
const TOKEN_KEY = 'knowledge.token';

let state: SessionState = { loaded: false, server: null, token: null, via: null, account: null, tokenRejected: false };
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
      if (token) {
        set({ loaded: true, server: server || BUILT_IN_SERVER || null, token, via: 'token' });
        return;
      }
      const account = supabase ? (await supabase.auth.getSession().catch(() => null))?.data.session : null;
      set({ loaded: true, server: server || BUILT_IN_SERVER || null, ...fromAccount(account ?? null) });
    })();
    supabase?.auth.onAuthStateChange((_event, account) => {
      // A pasted token wins; otherwise follow the sign-in (renewed, signed in, signed out).
      if (state.via === 'token') return;
      const wasIn = state.via === 'account';
      set(fromAccount(account));
      if (wasIn && !account) emitSignOut();
    });
  }
  return loading;
}

function fromAccount(account: Session | null): Pick<SessionState, 'token' | 'via' | 'account'> {
  return account
    ? { token: account.access_token, via: 'account', account: account.user.email ?? null }
    : { token: null, via: null, account: null };
}

/**
 * The token for the next request. A sign-in's token lasts an hour; this renews it first when it
 * has run out (the app was in the background), so a request never goes with a stale one.
 */
export async function currentToken(): Promise<string | null> {
  if (state.via !== 'account' || !supabase) return state.token;
  const { data } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
  return data.session?.access_token ?? null;
}

/** After a sign-in was let in by the server: remember the address. */
export async function saveServer(server: string): Promise<void> {
  await secureSet(SERVER_KEY, server);
  set({ server, tokenRejected: false });
}

/** After Setup checked both: remember them. */
export async function saveCredentials(server: string, token: string): Promise<void> {
  await Promise.all([secureSet(SERVER_KEY, server), secureSet(TOKEN_KEY, token)]);
  set({ server, token, via: 'token', account: null, tokenRejected: false });
}

/** A 401 anywhere: forget the token, keep the address, tell Setup why. */
export async function rejectToken(): Promise<void> {
  if (!state.token) return;
  const via = state.via;
  set({ token: null, via: null, account: null, tokenRejected: true });
  emitSignOut();
  await (via === 'account' ? endAccount() : secureDelete(TOKEN_KEY));
}

/** Sign out from Settings: forget the token, keep the address. */
export async function signOut(): Promise<void> {
  const via = state.via;
  set({ token: null, via: null, account: null, tokenRejected: false });
  emitSignOut();
  await (via === 'account' ? endAccount() : secureDelete(TOKEN_KEY));
}

/** Forget the sign-in on this phone (the listener above sees it and stays signed out). */
export async function endAccount(): Promise<void> {
  await supabase?.auth.signOut({ scope: 'local' }).catch(() => {});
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
