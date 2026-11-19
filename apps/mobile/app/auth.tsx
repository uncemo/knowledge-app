import { useEffect, useRef } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { confirmOwner, finishEmailLink } from '@/src/auth/providers';
import { Text } from '@/src/components/ui';
import { getSession } from '@/src/storage/session';
import { useTheme } from '@/src/theme';

/** Past this, give up and say so instead of spinning forever. */
const GIVE_UP_MS = 20_000;
const TOO_LONG = 'That took too long. Check your connection and try again.';

/**
 * Where the email link (and Google, on the web) comes back with ?code=. Finish the sign-in, check
 * it is the owner, then open the app; otherwise back to sign-in with the reason.
 */
export default function AuthReturn() {
  const t = useTheme();
  const qc = useQueryClient();
  const params = useLocalSearchParams<{ code?: string }>();
  const done = useRef(false);

  useEffect(() => {
    if (done.current) return;
    done.current = true;
    let finished = false;
    const leave = (error: string | null) => {
      if (finished) return;
      finished = true;
      if (router.canDismiss()) router.dismissAll();
      if (error) router.replace({ pathname: '/setup', params: { error } });
      else router.replace('/');
    };
    const timer = setTimeout(() => leave(TOO_LONG), GIVE_UP_MS);
    void (async () => {
      const now = getSession();
      // Already in (an old link tapped again, say): just open the app.
      if (now.token && now.confirmed) {
        leave(null);
        return;
      }
      const code = typeof params.code === 'string' ? params.code : null;
      if (!code) {
        leave("That sign-in link didn't work. Ask for a new one below.");
        return;
      }
      const result = await finishEmailLink(code);
      if (result.ok) qc.clear(); // before the app opens, not after
      const problem = result.ok ? await confirmOwner(result.session) : 'cancelled' in result ? null : result.error;
      leave(problem);
    })().finally(() => clearTimeout(timer));
    return () => clearTimeout(timer);
  }, [params, qc]);

  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, backgroundColor: t.colors.bg }}>
      <ActivityIndicator color={t.colors.textMuted} />
      <Text variant="footnote" tone="muted" accessibilityLiveRegion="polite">
        Signing you in...
      </Text>
    </View>
  );
}
