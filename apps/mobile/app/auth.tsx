import { useEffect, useRef } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { confirmOwner, finishEmailLink } from '@/src/auth/providers';
import { useTheme } from '@/src/theme';

/**
 * Where the email link (and Google, on the web) comes back with ?code=. Finish the sign-in, check
 * it is the owner, then open the app; otherwise back to sign-in with the reason.
 */
export default function AuthReturn() {
  const t = useTheme();
  const qc = useQueryClient();
  const params = useLocalSearchParams<{ code?: string; error_description?: string }>();
  const done = useRef(false);

  useEffect(() => {
    if (done.current) return;
    done.current = true;
    void (async () => {
      const code = typeof params.code === 'string' ? params.code : null;
      if (!code) {
        router.replace({ pathname: '/setup', params: params.error_description ? { error: params.error_description } : {} });
        return;
      }
      const result = await finishEmailLink(code);
      const problem = result.ok ? await confirmOwner() : 'cancelled' in result ? null : result.error;
      if (problem) {
        router.replace({ pathname: '/setup', params: { error: problem } });
        return;
      }
      qc.clear();
      router.replace('/');
    })();
  }, [params, qc]);

  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: t.colors.bg }}>
      <ActivityIndicator color={t.colors.textMuted} />
    </View>
  );
}
