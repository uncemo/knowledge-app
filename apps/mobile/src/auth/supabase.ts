// Supabase is used for sign-in only. Everything else goes to our own server with the session's
// access token, and the server lets in only the owner's addresses.
import 'react-native-url-polyfill/auto';
import { AppState, Platform } from 'react-native';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { secureDelete, secureGet, secureSet } from '@/src/storage/secure';

const URL = process.env.EXPO_PUBLIC_SUPABASE_URL?.trim() ?? '';
const KEY = process.env.EXPO_PUBLIC_SUPABASE_KEY?.trim() ?? '';

/** Built in when the build knows the Supabase project; otherwise only a token works. */
export const supabase: SupabaseClient | null =
  URL && KEY
    ? createClient(URL, KEY, {
        auth: {
          storage: { getItem: secureGet, setItem: secureSet, removeItem: secureDelete },
          // PKCE so Google can finish inside the app (exchangeCodeForSession).
          flowType: 'pkce',
          autoRefreshToken: true,
          persistSession: true,
          // The app exchanges codes itself (/auth, Google); letting the client do it too would
          // use up the one-time code first.
          detectSessionInUrl: false,
        },
      })
    : null;

// Renew the sign-in only while the app is open (Supabase's advice for React Native).
if (supabase && Platform.OS !== 'web') {
  AppState.addEventListener('change', (s) => {
    if (s === 'active') void supabase.auth.startAutoRefresh();
    else void supabase.auth.stopAutoRefresh();
  });
}
