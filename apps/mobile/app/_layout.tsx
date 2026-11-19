import { useEffect, useState } from 'react';
import { AppState, Platform, View, type AppStateStatus } from 'react-native';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider, useRouter, useSegments, type Theme as NavTheme } from 'expo-router';
import { Directory, Paths } from 'expo-file-system';
import { Image } from 'expo-image';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { setUnauthorizedHandler } from '@/src/api/client';
import { api } from '@/src/api/endpoints';
import { queryDefaults } from '@/src/api/hooks';
import { IconButton, ToastProvider } from '@/src/components/ui';
import { applyHealth, loadAiStatus } from '@/src/lib/aiStatus';
import { kvDelete } from '@/src/storage';
import { loadSession, onSignOut, rejectToken, useSession } from '@/src/storage/session';
import { useTheme } from '@/src/theme';

void SplashScreen.preventAutoHideAsync().catch(() => {});

// Refetch on app focus (native). On web react-query listens to window focus itself.
if (Platform.OS !== 'web') {
  focusManager.setEventListener((handleFocus) => {
    const sub = AppState.addEventListener('change', (s: AppStateStatus) => handleFocus(s === 'active'));
    return () => sub.remove();
  });
}

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { ...queryDefaults, refetchOnWindowFocus: true },
      mutations: { retry: false },
    },
  });
}

function Gate() {
  const t = useTheme();
  const router = useRouter();
  const segments = useSegments();
  const { loaded, token, confirmed } = useSession();
  const signedIn = !!token && confirmed;
  useAiHealthCheck(loaded && signedIn);

  useEffect(() => {
    if (!loaded) return;
    void SplashScreen.hideAsync().catch(() => {});
    const here = segments[0] as string | undefined;
    // /auth finishes a sign-in by itself (and leaves on its own); don't move it halfway.
    if (here === 'auth') return;
    if (!signedIn && here !== 'setup') {
      // Drop the screens of the old session too, so signing back in doesn't stack a second set of tabs.
      if (router.canDismiss()) router.dismissAll();
      router.replace('/setup');
    } else if (signedIn && here === 'setup') {
      // Signed in (here, or the session came back after an offline start): open the app.
      router.replace('/');
    }
  }, [loaded, signedIn, segments, router]);

  if (!loaded) return <View style={{ flex: 1, backgroundColor: t.colors.bg }} />;

  return (
    <Stack
      screenOptions={({ navigation }) => ({
        contentStyle: { backgroundColor: t.colors.bg },
        headerStyle: { backgroundColor: t.colors.bg },
        headerTintColor: t.colors.accent,
        headerTitleStyle: { color: t.colors.text, fontWeight: '600' },
        headerShadowVisible: false,
        headerBackButtonDisplayMode: 'minimal',
        // A page opened straight from a link (or after a reload on web) has nothing to go back
        // to and no tab bar: offer Home instead of leaving the owner stuck.
        headerLeft: navigation.canGoBack()
          ? undefined
          : () => (
              <IconButton
                icon="chevron-back"
                tone="accent"
                accessibilityLabel="Home"
                onPress={() => router.replace('/')}
                style={{ marginLeft: Platform.OS === 'web' ? 4 : -12 }}
              />
            ),
      })}
    >
      <Stack.Screen name="(tabs)" options={{ headerShown: false, title: 'Home' }} />
      <Stack.Screen name="setup" options={{ headerShown: false, gestureEnabled: false, animation: 'fade' }} />
      <Stack.Screen name="auth" options={{ headerShown: false, gestureEnabled: false, animation: 'fade' }} />
      <Stack.Screen name="settings" options={{ title: 'Settings' }} />
      <Stack.Screen name="entry/[id]" options={{ title: 'Note' }} />
      <Stack.Screen
        name="file/[entryId]"
        options={{ headerShown: false, presentation: 'fullScreenModal', contentStyle: { backgroundColor: '#000' } }}
      />
      <Stack.Screen name="thing/[id]" options={{ title: '' }} />
      <Stack.Screen name="tag/[name]" options={{ title: '' }} />
      <Stack.Screen name="tags" options={{ title: 'Tags' }} />
    </Stack>
  );
}

/**
 * Ask GET /health at launch and whenever the app comes back to the front. A server that reports
 * `ai` there sets the "assistant not set up" state right away, without waiting for a 503.
 */
function useAiHealthCheck(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const check = () => {
      api.health().then(applyHealth, () => {});
    };
    check();
    const sub = AppState.addEventListener('change', (s: AppStateStatus) => {
      if (s === 'active') check();
    });
    return () => sub.remove();
  }, [enabled]);
}

/**
 * After signing out, nothing of that account stays on the phone: the map's saved layout and
 * camera, downloaded files, and cached photos.
 */
async function forgetDeviceCopies() {
  await Promise.all(
    ['map.snapshot.v4', 'map.camera.v4'].map((key) => kvDelete(key).catch(() => undefined)),
  );
  try {
    const dir = new Directory(Paths.cache, 'files');
    if (dir.exists) dir.delete();
  } catch {
    // Nothing there.
  }
  await Promise.all([Image.clearDiskCache().catch(() => false), Image.clearMemoryCache().catch(() => false)]);
}

export default function RootLayout() {
  const t = useTheme();
  const [queryClient] = useState(makeQueryClient);
  const router = useRouter();

  useEffect(() => {
    void loadSession();
    void loadAiStatus();
  }, []);

  // A 401 anywhere: forget the token (keep the address and drafts), go to Setup.
  useEffect(() => {
    // The Gate moves to Setup once the token is gone.
    setUnauthorizedHandler(() => void rejectToken());
    const off = onSignOut(() => {
      queryClient.clear();
      void forgetDeviceCopies();
    });
    return () => {
      setUnauthorizedHandler(null);
      off();
    };
  }, [queryClient, router]);

  const base = t.scheme === 'dark' ? DarkTheme : DefaultTheme;
  const navTheme: NavTheme = {
    ...base,
    colors: {
      ...base.colors,
      primary: t.colors.accent,
      background: t.colors.bg,
      card: t.colors.surface,
      text: t.colors.text,
      border: t.colors.border,
      notification: t.colors.accent,
    },
  };

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: t.colors.bg }}>
      <SafeAreaProvider>
        <QueryClientProvider client={queryClient}>
          <ThemeProvider value={navTheme}>
            <ToastProvider>
              <StatusBar style={t.scheme === 'dark' ? 'light' : 'dark'} />
              <Gate />
            </ToastProvider>
          </ThemeProvider>
        </QueryClientProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
