import { Platform } from 'react-native';
import * as AppleAuthentication from 'expo-apple-authentication';
import * as Linking from 'expo-linking';
import * as WebBrowser from 'expo-web-browser';
import type { Session } from '@supabase/supabase-js';
import { ApiError } from '@/src/api/errors';
import { request } from '@/src/api/client';
import { adoptAccount, BUILT_IN_SERVER, endAccount } from '@/src/storage/session';
import { supabase } from './supabase';

WebBrowser.maybeCompleteAuthSession();

/** A sign-in that Supabase accepted carries its session; the server has not seen it yet. */
export type SignInResult = { ok: true; session: Session } | { ok: false; error: string } | { ok: false; cancelled: true };

const NOT_SET_UP: SignInResult = { ok: false, error: "Sign-in isn't set up in this build." };
const APPLE_FAILED: SignInResult = { ok: false, error: "Apple sign-in didn't finish. Try again." };
const GOOGLE_FAILED: SignInResult = { ok: false, error: "Google sign-in didn't finish. Try again." };

/** Shown on iPhones (the Apple button), decided at once so the screen doesn't jump. */
export const APPLE_SHOWN = Platform.OS === 'ios' && !!supabase;

export async function appleAvailable(): Promise<boolean> {
  if (!APPLE_SHOWN) return false;
  return AppleAuthentication.isAvailableAsync().catch(() => false);
}

/** Apple's own sheet on the phone, then Supabase checks Apple's signed answer. */
export async function signInWithApple(): Promise<SignInResult> {
  if (!supabase) return NOT_SET_UP;
  let identityToken: string | null;
  try {
    // Only the email: the server knows the owner by it. The name is never used.
    const cred = await AppleAuthentication.signInAsync({
      requestedScopes: [AppleAuthentication.AppleAuthenticationScope.EMAIL],
    });
    identityToken = cred.identityToken;
  } catch (e) {
    if ((e as { code?: string })?.code === 'ERR_REQUEST_CANCELED') return { ok: false, cancelled: true };
    return APPLE_FAILED;
  }
  if (!identityToken) return APPLE_FAILED;
  const { data, error } = await supabase.auth.signInWithIdToken({ provider: 'apple', token: identityToken });
  return error || !data.session ? APPLE_FAILED : { ok: true, session: data.session };
}

/** Where Google and the email link send the browser back: knowledge://auth (web: /auth). */
function redirectUri(): string {
  return Linking.createURL('/auth');
}

/** Google in the system sign-in sheet, back to the app with a code (PKCE). */
export async function signInWithGoogle(): Promise<SignInResult> {
  if (!supabase) return NOT_SET_UP;
  const redirectTo = redirectUri();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo, skipBrowserRedirect: true, queryParams: { prompt: 'select_account' } },
  });
  if (error || !data.url) return GOOGLE_FAILED;
  const result = await WebBrowser.openAuthSessionAsync(data.url, redirectTo);
  if (result.type !== 'success') return { ok: false, cancelled: true };
  const { queryParams } = Linking.parse(result.url);
  const code = typeof queryParams?.code === 'string' ? queryParams.code : null;
  if (!code) return GOOGLE_FAILED;
  const { data: done, error: exchange } = await supabase.auth.exchangeCodeForSession(code);
  return exchange || !done.session ? GOOGLE_FAILED : { ok: true, session: done.session };
}

/** Email a sign-in link. Tapped on this phone, it opens the app at /auth, signed in. */
export async function sendEmailLink(email: string): Promise<SignInResult | { ok: true }> {
  if (!supabase) return NOT_SET_UP;
  const { error } = await supabase.auth.signInWithOtp({
    email: email.trim(),
    options: { shouldCreateUser: true, emailRedirectTo: redirectUri() },
  });
  if (!error) return { ok: true };
  if (/rate|seconds|security purposes/i.test(error.message)) {
    return { ok: false, error: 'Too many emails asked for. Wait a minute and try again.' };
  }
  return { ok: false, error: "That email couldn't be sent. Check the address and try again." };
}

/** The email link came back with a code: finish the sign-in it started on this phone. */
export async function finishEmailLink(code: string): Promise<SignInResult> {
  if (!supabase) return NOT_SET_UP;
  const { data, error } = await supabase.auth.exchangeCodeForSession(code);
  return error || !data.session
    ? {
        ok: false,
        error:
          'That link has expired, was already used, or was opened on another phone. If you asked for more ' +
          'than one, only the newest works. Ask for a new one below.',
      }
    : { ok: true, session: data.session };
}

const APPLE_HID_EMAIL =
  "You chose Hide My Email, so the server can't tell it's you. On your iPhone go to Settings → your name → " +
  'Sign-In & Security → Sign in with Apple → Knowledge, tap Stop Using, then sign in again and choose Share My Email.';

/**
 * Signed in with Supabase: ask our server whether this account is the owner's, with that sign-in's
 * own token. Returns null when it is (the app then uses it); otherwise signs out again and says why.
 */
export async function confirmOwner(session: Session): Promise<string | null> {
  try {
    await request('/entries', {
      server: BUILT_IN_SERVER,
      token: session.access_token,
      query: { limit: 1 },
      skipAuthHandler: true,
    });
    await adoptAccount(session, BUILT_IN_SERVER);
    return null;
  } catch (err) {
    const who = session.user.email ?? '';
    // Drop the sign-in we just made (a pasted token in use is kept separately and stays).
    await endAccount();
    if (err instanceof ApiError && err.status === 401) {
      return who.endsWith('privaterelay.appleid.com')
        ? APPLE_HID_EMAIL
        : `${who || 'This account'} isn't allowed into this app. Sign in with the account you set it up with.`;
    }
    if (err instanceof ApiError && err.status === 0) return "Can't reach your server. Check your connection and try again.";
    return 'The server had a problem. Try again in a moment.';
  }
}
