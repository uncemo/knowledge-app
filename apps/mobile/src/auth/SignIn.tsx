import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import * as AppleAuthentication from 'expo-apple-authentication';
import { router } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Banner, Button, Text } from '@/src/components/ui';
import { useSession } from '@/src/storage/session';
import { useTheme } from '@/src/theme';
import { appleAvailable, confirmOwner, sendEmailLink, signInWithApple, signInWithGoogle, type SignInResult } from './providers';

type Busy = 'apple' | 'google' | 'send' | 'check' | null;

/**
 * Sign in with Apple, Google or an emailed link. Only the owner's addresses get past the server.
 * `initialError` comes from /auth when an email link could not be used.
 */
export function SignIn({ onUseToken, initialError }: { onUseToken: () => void; initialError?: string | null }) {
  const t = useTheme();
  const qc = useQueryClient();
  const session = useSession();
  const [apple, setApple] = useState(false);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(initialError ?? null);
  const [email, setEmail] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);

  useEffect(() => {
    void appleAvailable().then(setApple);
  }, []);

  const run = async (which: Busy, go: () => Promise<SignInResult>) => {
    if (busy) return;
    setError(null);
    setBusy(which);
    try {
      const result = await go();
      if (!result.ok) {
        if (!('cancelled' in result)) setError(result.error);
        return;
      }
      setBusy('check');
      const problem = await confirmOwner();
      if (problem) {
        setError(problem);
        return;
      }
      qc.clear();
      router.replace('/');
    } finally {
      setBusy(null);
    }
  };

  const validEmail = /^\S+@\S+\.\S+$/.test(email.trim());

  const sendLink = async () => {
    if (!validEmail || busy) return;
    setError(null);
    setBusy('send');
    const r = await sendEmailLink(email);
    setBusy(null);
    if (r.ok) setSentTo(email.trim());
    else if (!('cancelled' in r)) setError(r.error);
  };

  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: t.colors.bg }]}>
      <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          contentContainerStyle={[styles.content, { paddingHorizontal: t.spacing.gutter }]}
          keyboardShouldPersistTaps="handled"
        >
          <Text variant="largeTitle" accessibilityRole="header">
            Knowledge
          </Text>
          <Text variant="body" tone="muted" style={{ marginTop: t.spacing.xs }}>
            Sign in to open your map.
          </Text>

          {session.tokenRejected ? (
            <Banner tone="warning" text="You were signed out. Sign in again." style={{ marginTop: t.spacing.xl }} />
          ) : null}

          <View style={{ marginTop: t.spacing.xl, gap: t.spacing.sm }}>
            {apple ? (
              <AppleAuthentication.AppleAuthenticationButton
                buttonType={AppleAuthentication.AppleAuthenticationButtonType.CONTINUE}
                buttonStyle={
                  t.scheme === 'dark'
                    ? AppleAuthentication.AppleAuthenticationButtonStyle.WHITE
                    : AppleAuthentication.AppleAuthenticationButtonStyle.BLACK
                }
                cornerRadius={t.radii.md}
                style={styles.apple}
                onPress={() => void run('apple', signInWithApple)}
              />
            ) : null}
            <Button
              label="Continue with Google"
              icon="logo-google"
              variant="secondary"
              fullWidth
              loading={busy === 'google'}
              disabled={!!busy && busy !== 'google'}
              onPress={() => void run('google', signInWithGoogle)}
              testID="signin-google"
            />
          </View>

          <View style={styles.or}>
            <View style={[styles.rule, { backgroundColor: t.colors.border }]} />
            <Text variant="footnote" tone="faint">
              or with email
            </Text>
            <View style={[styles.rule, { backgroundColor: t.colors.border }]} />
          </View>

          <View style={{ gap: t.spacing.sm }}>
            <TextInput
              value={email}
              onChangeText={(v) => {
                setEmail(v);
                setSentTo(null);
              }}
              placeholder="you@example.com"
              placeholderTextColor={t.colors.textFaint}
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="email"
              textContentType="emailAddress"
              returnKeyType="send"
              onSubmitEditing={sendLink}
              accessibilityLabel="Email"
              maxFontSizeMultiplier={t.maxFontSizeMultiplier}
              style={[
                styles.input,
                t.type.body,
                {
                  color: t.colors.text,
                  backgroundColor: t.colors.surface,
                  borderColor: t.colors.border,
                  borderRadius: t.radii.md,
                },
              ]}
              testID="signin-email"
            />
            <Button
              label={sentTo ? 'Send it again' : 'Email me a sign-in link'}
              variant="secondary"
              fullWidth
              loading={busy === 'send'}
              disabled={!validEmail || (!!busy && busy !== 'send')}
              onPress={sendLink}
              testID="signin-send"
            />
            {sentTo ? (
              <Text variant="footnote" tone="muted" accessibilityLiveRegion="polite">
                Sent to {sentTo}. Open the email on this phone and tap “Sign in”.
              </Text>
            ) : null}
          </View>

          {busy === 'check' ? (
            <Text variant="footnote" tone="muted" style={{ marginTop: t.spacing.md }}>
              Checking…
            </Text>
          ) : null}
          {error ? (
            <Text variant="footnote" tone="danger" style={{ marginTop: t.spacing.md }} accessibilityLiveRegion="polite">
              {error}
            </Text>
          ) : null}

          <Button
            label="Use a token instead"
            variant="plain"
            size="sm"
            onPress={onUseToken}
            style={[styles.left, { marginTop: t.spacing.xl }]}
          />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { width: '100%', maxWidth: 480, alignSelf: 'center', paddingTop: 64, paddingBottom: 48 },
  input: { minHeight: 48, paddingHorizontal: 14, paddingVertical: 12, borderWidth: StyleSheet.hairlineWidth },
  apple: { height: 48, width: '100%' },
  or: { flexDirection: 'row', alignItems: 'center', gap: 10, marginVertical: 20 },
  rule: { flex: 1, height: StyleSheet.hairlineWidth },
  left: { alignSelf: 'flex-start' },
});
