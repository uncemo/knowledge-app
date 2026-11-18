import { Platform } from 'react-native';
import * as AppleAuthentication from 'expo-apple-authentication';
import * as Linking from 'expo-linking';
import * as WebBrowser from 'expo-web-browser';
import { ApiError } from '@/src/api/errors';
import { request } from '@/src/api/client';
import { BUILT_IN_SERVER, currentToken, endAccount, getSession, saveServer } from '@/src/storage/session';
import { supabase } from './supabase';

WebBrowser.maybeCompleteAuthSession();

export type SignInResult = { ok: true } | { ok: false; error: string } | { ok: false; cancelled: true };

const NOT_SET_UP: SignInResult = { ok: false, error: "Sign-in isn't set up in this build." };

export async function appleAvailable(): Promise<boolean> {
  if (Platform.OS !== 'ios' || !supabase) return false;
  return AppleAuthentication.isAvailableAsync().catch(() => false);
}

/** Apple's own sheet on the phone, then Supabase checks Apple's signed answer. */
export async function signInWithApple(): Promise<SignInResult> {
  if (!supabase) return NOT_SET_UP;
  let identityToken: string | null;
  try {
    const cred = await AppleAuthentication.signInAsync({
      requestedScopes: [
        AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
        AppleAuthentication.AppleAuthenticationScope.EMAIL,
      ],
    });
    identityToken = cred.identityToken;
  } catch (e) {
    if ((e as { code?: string })?.code === 'ERR_REQUEST_CANCELED') return { ok: false, cancelled: true };
    return { ok: false, error: 'Apple sign-in failed. Try again.' };
  }
  if (!identityToken) return { ok: false, error: 'Apple sign-in failed. Try again.' };
  const { error } = await supabase.auth.signInWithIdToken({ provider: 'apple', token: identityToken });
  return error ? { ok: false, error: error.message } : { ok: true };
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
  if (error || !data.url) return { ok: false, error: error?.message ?? 'Could not start Google sign-in.' };
  const result = await WebBrowser.openAuthSessionAsync(data.url, redirectTo);
  if (result.type !== 'success') return { ok: false, cancelled: true };
  const { queryParams } = Linking.parse(result.url);
  const code = typeof queryParams?.code === 'string' ? queryParams.code : null;
  if (!code) {
    const why = typeof queryParams?.error_description === 'string' ? queryParams.error_description : null;
    return { ok: false, error: why ?? 'Google sign-in did not finish.' };
  }
  const { error: exchange } = await supabase.auth.exchangeCodeForSession(code);
  return exchange ? { ok: false, error: exchange.message } : { ok: true };
}

/** Email a sign-in link. Tapped on this phone, it opens the app at /auth, signed in. */
export async function sendEmailLink(email: string): Promise<SignInResult> {
  if (!supabase) return NOT_SET_UP;
  const { error } = await supabase.auth.signInWithOtp({
    email: email.trim(),
    options: { shouldCreateUser: true, emailRedirectTo: redirectUri() },
  });
  if (!error) return { ok: true };
  if (/rate|seconds/i.test(error.message)) return { ok: false, error: 'Too many emails asked for. Wait a minute and try again.' };
  return { ok: false, error: error.message };
}

/** The email link came back with a code: finish the sign-in it started on this phone. */
export async function finishEmailLink(code: string): Promise<SignInResult> {
  if (!supabase) return NOT_SET_UP;
  const { error } = await supabase.auth.exchangeCodeForSession(code);
  return error
    ? { ok: false, error: 'That link has expired or was opened on another device. Ask for a new one here.' }
    : { ok: true };
}

const APPLE_HID_EMAIL =
  'Apple hid your email, so the server can’t tell it’s you. In Settings → your name → Sign in with Apple, ' +
  'stop using it with Knowledge, then sign in again and choose Share My Email.';

/**
 * Signed in with Supabase: ask our server whether this account is the owner's. Returns null when
 * it is (the address is saved); otherwise signs out again and says why.
 */
export async function confirmOwner(): Promise<string | null> {
  try {
    const token = await currentToken();
    await request('/entries', { server: BUILT_IN_SERVER, token, query: { limit: 1 }, skipAuthHandler: true });
    await saveServer(BUILT_IN_SERVER);
    return null;
  } catch (err) {
    const who = getSession().account ?? '';
    await endAccount();
    if (err instanceof ApiError && err.status === 401) {
      return who.endsWith('privaterelay.appleid.com')
        ? APPLE_HID_EMAIL
        : `${who || 'This account'} can't open this Knowledge. Sign in with your own account.`;
    }
    if (err instanceof ApiError && err.status === 0) return "Can't reach your server. Check your connection and try again.";
    return 'The server had a problem. Try again in a moment.';
  }
}
