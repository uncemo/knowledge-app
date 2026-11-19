import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import * as AppleAuthentication from 'expo-apple-authentication';
import { useQueryClient } from '@tanstack/react-query';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Banner, Button, Text } from '@/src/components/ui';
import { useSession } from '@/src/storage/session';
import { useTheme } from '@/src/theme';
import {
  APPLE_SHOWN,
  appleAvailable,
  confirmOwner,
  sendEmailLink,
  signInWithApple,
  signInWithGoogle,
  type SignInResult,
} from './providers';

type Busy = 'apple' | 'google' | 'send' | 'check' | null;

/** The pasted-token form is for the local demo server while developing, not for the owner. */
const SHOW_TOKEN_FORM = __DEV__;

/**
 * Sign in with Apple, Google or an emailed link. Only the owner's account gets past the server;
 * once it does, the root layout opens the app. `initialError` comes from /auth when an email link
 * could not be used.
 */
export function SignIn({ onUseToken, initialError }: { onUseToken: () => void; initialError?: string | null }) {
  const t = useTheme();
  const qc = useQueryClient();
  const session = useSession();
  // Shown straight away on iPhones (no jump); hidden only if this phone turns out not to have it.
  const [apple, setApple] = useState(APPLE_SHOWN);
  const [busy, setBusy] = useState<Busy>(null);
  // Set at once, so a double tap in the same frame can't start two sign-ins.
  const busyRef = useRef(false);
  const [error, setError] = useState<string | null>(initialError ?? null);
  const [email, setEmail] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);

  useEffect(() => {
    if (APPLE_SHOWN) void appleAvailable().then(setApple);
  }, []);

  const start = (which: Busy): boolean => {
    if (busyRef.current) return false;
    busyRef.current = true;
    setError(null);
    setBusy(which);
    return true;
  };
  const stop = () => {
    busyRef.current = false;
    setBusy(null);
  };

  const run = async (which: Busy, go: () => Promise<SignInResult>) => {
    if (!start(which)) return;
    try {
      const result = await go();
      if (!result.ok) {
        if (!('cancelled' in result)) setError(result.error);
        return;
      }
      setBusy('check');
      // Start clean first: the root layout opens the app the moment the server says yes.
      qc.clear();
      const problem = await confirmOwner(result.session);
      if (problem) setError(problem);
    } finally {
      stop();
    }
  };

  const validEmail = /^\S+@\S+\.\S+$/.test(email.trim());

  const sendLink = async () => {
    if (!validEmail || !start('send')) return;
    try {
      const r = await sendEmailLink(email);
      if (r.ok) setSentTo(email.trim());
      else if (!('cancelled' in r)) setError(r.error);
    } finally {
      stop();
    }
  };

  const signingIn = busy === 'apple' || busy === 'check';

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
            Sign in to your notes.
          </Text>

          {session.tokenRejected ? (
            <Banner tone="warning" text="You were signed out. Sign in again." style={{ marginTop: t.spacing.xl }} />
          ) : null}

          <View style={{ marginTop: t.spacing.xl, gap: t.spacing.sm }}>
            {apple ? (
              <View
                style={[styles.appleWrap, !!busy && busy !== 'apple' ? styles.dimmed : null]}
                pointerEvents={busy ? 'none' : 'auto'}
              >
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
                {signingIn && busy === 'apple' ? (
                  <View style={[styles.appleBusy, { borderRadius: t.radii.md }]} pointerEvents="none">
                    <ActivityIndicator color={t.scheme === 'dark' ? '#000' : '#fff'} />
                  </View>
                ) : null}
              </View>
            ) : null}
            <Button
              label="Continue with Google"
              icon="logo-google"
              variant="secondary"
              fullWidth
              loading={busy === 'google'}
              disabled={!!busy && busy !== 'google'}
              onPress={() => void run('google', signInWithGoogle)}
              style={styles.tall}
              testID="signin-google"
            />
          </View>

          {busy === 'check' ? (
            <View style={[styles.status, { marginTop: t.spacing.md }]}>
              <ActivityIndicator size="small" color={t.colors.textMuted} />
              <Text variant="footnote" tone="muted" accessibilityLiveRegion="polite">
                Signing you in...
              </Text>
            </View>
          ) : null}
          {error ? (
            <Text variant="footnote" tone="danger" style={{ marginTop: t.spacing.md }} accessibilityLiveRegion="polite">
              {error}
            </Text>
          ) : null}

          <View style={styles.or}>
            <View style={[styles.rule, { backgroundColor: t.colors.border }]} />
            <Text variant="footnote" tone="muted">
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
                setError(null);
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
              label={sentTo ? 'Send a new link' : 'Email me a sign-in link'}
              variant="secondary"
              fullWidth
              loading={busy === 'send'}
              disabled={!validEmail || (!!busy && busy !== 'send')}
              onPress={sendLink}
              style={styles.tall}
              testID="signin-send"
            />
            {sentTo ? (
              <Text variant="footnote" tone="muted" accessibilityLiveRegion="polite">
                Sent to {sentTo}. Open it on this phone and tap the link; it works for an hour, and only the newest one
                works. Not there? Check spam.
              </Text>
            ) : null}
          </View>

          {SHOW_TOKEN_FORM ? (
            <Button
              label="Use a token instead"
              variant="plain"
              size="sm"
              onPress={onUseToken}
              style={[styles.left, { marginTop: t.spacing.xl }]}
            />
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { width: '100%', maxWidth: 480, alignSelf: 'center', paddingTop: 64, paddingBottom: 48 },
  input: { minHeight: 48, paddingHorizontal: 14, paddingVertical: 12, borderWidth: StyleSheet.hairlineWidth },
  appleWrap: { position: 'relative' },
  apple: { height: 48, width: '100%' },
  appleBusy: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  dimmed: { opacity: 0.45 },
  tall: { minHeight: 48 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  or: { flexDirection: 'row', alignItems: 'center', gap: 10, marginVertical: 20 },
  rule: { flex: 1, height: StyleSheet.hairlineWidth },
  left: { alignSelf: 'flex-start' },
});
