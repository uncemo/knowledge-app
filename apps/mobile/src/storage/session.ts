import { useSyncExternalStore } from 'react';
import { isAuthRetryableFetchError, type Session } from '@supabase/supabase-js';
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
  /**
   * The server has let this token or account in. A sign-in is only trusted once the server said
   * yes to it; until then the app stays on the sign-in screen.
   */
  confirmed: boolean;
  /** Set when a request was refused (401); Setup says the owner was signed out. */
  tokenRejected: boolean;
};

/** Network trouble while renewing a sign-in: thrown so requests report "offline", not "signed out". */
export class SessionOffline extends Error {}

const SERVER_KEY = 'knowledge.server';
const TOKEN_KEY = 'knowledge.token';
/** The Supabase user the server last let in. */
const CONFIRMED_KEY = 'knowledge.confirmedUser';
/** How long launch waits for Supabase before going on with the stored sign-in. */
const LAUNCH_WAIT_MS = 2500;

let state: SessionState = {
  loaded: false,
  server: null,
  token: null,
  via: null,
  account: null,
  confirmed: false,
  tokenRejected: false,
};
let confirmedUser: string | null = null;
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

function fromAccount(account: Session | null): Pick<SessionState, 'token' | 'via' | 'account' | 'confirmed'> {
  return account
    ? {
        token: account.access_token,
        via: 'account',
        account: account.user.email ?? null,
        confirmed: !!confirmedUser && account.user.id === confirmedUser,
      }
    : { token: null, via: null, account: null, confirmed: false };
}

/**
 * The stored sign-in without asking Supabase. getSession() renews an expired one first, and
 * offline that retries for about 30 s; launch must not wait for that.
 */
async function storedAccount(): Promise<Session | null> {
  if (!supabase) return null;
  const timeout = new Promise<'slow'>((resolve) => setTimeout(() => resolve('slow'), LAUNCH_WAIT_MS));
  const result = await Promise.race([supabase.auth.getSession().catch(() => null), timeout]);
  if (result !== 'slow') return result?.data.session ?? null;
  // Slow (offline, expired): use what is stored; requests renew it once the network is back.
  const key = (supabase.auth as unknown as { storageKey?: string }).storageKey;
  const raw = key ? await secureGet(key) : null;
  try {
    const parsed = raw ? (JSON.parse(raw) as Session) : null;
    return parsed?.access_token && parsed.user ? parsed : null;
  } catch {
    return null;
  }
}

let loading: Promise<void> | null = null;

/** Read the stored address and token. Safe to call more than once. */
export function loadSession(): Promise<void> {
  if (!loading) {
    loading = (async () => {
      const [server, token, confirmed] = await Promise.all([
        secureGet(SERVER_KEY),
        secureGet(TOKEN_KEY),
        secureGet(CONFIRMED_KEY),
      ]);
      confirmedUser = confirmed || null;
      if (token) {
        set({ loaded: true, server: server || BUILT_IN_SERVER || null, token, via: 'token', confirmed: true });
        return;
      }
      const account = await storedAccount();
      set({ loaded: true, server: server || BUILT_IN_SERVER || null, ...fromAccount(account) });
    })();
    supabase?.auth.onAuthStateChange((_event, account) => {
      // A pasted token wins; otherwise follow the sign-in (renewed, signed in, signed out).
      if (state.via === 'token') return;
      const wasIn = state.via === 'account' && state.confirmed;
      set(fromAccount(account));
      if (wasIn && !account) emitSignOut();
    });
  }
  return loading;
}

/**
 * The token for the next request. A sign-in's token lasts an hour; this renews it first when it
 * has run out (the app was in the background), so a request never goes with a stale one.
 * Throws SessionOffline when renewing failed for lack of network.
 */
export async function currentToken(): Promise<string | null> {
  if (state.via !== 'account' || !supabase) return state.token;
  const { data, error } = await supabase.auth.getSession();
  if (error && isAuthRetryableFetchError(error)) throw new SessionOffline(error.message);
  return data.session?.access_token ?? null;
}

/**
 * After a request was refused with this sign-in's token: renew it once. Returns the new token, or
 * null when there is nothing better to try (then the owner really is signed out).
 */
export async function renewAccount(refused: string): Promise<string | null> {
  if (state.via !== 'account' || !supabase) return null;
  if (state.token && state.token !== refused) return state.token; // renewed meanwhile: try that
  const { data, error } = await supabase.auth.refreshSession();
  if (error && isAuthRetryableFetchError(error)) throw new SessionOffline(error.message);
  const next = data.session?.access_token ?? null;
  return next && next !== refused ? next : null;
}

/**
 * The server let this sign-in in: from now on the app uses it (a pasted token, if any, is
 * forgotten) and remembers the account, so the next launch opens straight away.
 */
export async function adoptAccount(account: Session, server: string): Promise<void> {
  confirmedUser = account.user.id;
  await Promise.all([secureSet(SERVER_KEY, server), secureSet(CONFIRMED_KEY, account.user.id), secureDelete(TOKEN_KEY)]);
  set({ server, ...fromAccount(account), tokenRejected: false });
}

/** After Setup checked both: remember them. */
export async function saveCredentials(server: string, token: string): Promise<void> {
  await Promise.all([secureSet(SERVER_KEY, server), secureSet(TOKEN_KEY, token)]);
  set({ server, token, via: 'token', account: null, confirmed: true, tokenRejected: false });
}

/** A 401 anywhere (after renewing failed): forget the token, keep the address, tell Setup why. */
export async function rejectToken(): Promise<void> {
  if (!state.token) return;
  const via = state.via;
  set({ token: null, via: null, account: null, confirmed: false, tokenRejected: true });
  emitSignOut();
  await (via === 'account' ? endAccount() : secureDelete(TOKEN_KEY));
}

/** Sign out from Settings: forget the token, keep the address. */
export async function signOut(): Promise<void> {
  const via = state.via;
  set({ token: null, via: null, account: null, confirmed: false, tokenRejected: false });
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
 * Called whenever the token is dropped (sign out or 401). The root layout clears the query cache
 * and what this device keeps of the map and files; Home and Ask clear their in-memory
 * conversation. Drafts on disk are kept.
 */
export function onSignOut(listener: () => void): () => void {
  signOutListeners.add(listener);
  return () => signOutListeners.delete(listener);
}
