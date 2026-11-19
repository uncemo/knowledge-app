import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, View } from 'react-native';
import Constants from 'expo-constants';
import { router } from 'expo-router';
import { useAgentLog, useHealth, useRetryEntries, useTidy } from '@/src/api';
import {
  Card,
  ConfirmBar,
  ErrorState,
  Icon,
  ListRow,
  Screen,
  Section,
  Skeleton,
  Text,
  useToast,
} from '@/src/components/ui';
import { AI_OFF_TEXT, formatTime, haptics, plural, toAppError } from '@/src/lib';
import { signOut, useSession } from '@/src/storage';
import { useTheme } from '@/src/theme';

const LOG_LIMIT = 200;
const LOG_SHOWN = 20;

type TidyResult = { kind: 'done'; did: string[] } | { kind: 'error'; message: string } | null;

/** Settings (DESIGN.md 4.11). Nothing here edits the map; to change server, sign out. */
export default function SettingsScreen() {
  const t = useTheme();
  const toast = useToast();
  const { server, token, via, account } = useSession();
  const health = useHealth(server ?? null);
  const log = useAgentLog(LOG_LIMIT);
  const tidy = useTidy();
  const retry = useRetryEntries();
  const [tidyResult, setTidyResult] = useState<TidyResult>(null);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const scrollRef = useRef<ScrollView>(null);
  // The question opens at the very bottom: bring it (and its buttons) into view.
  useEffect(() => {
    if (confirmSignOut) setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 50);
  }, [confirmSignOut]);
  const [signingOut, setSigningOut] = useState(false);
  const [pulling, setPulling] = useState(false);

  const refresh = async () => {
    setPulling(true);
    try {
      await Promise.all([health.refetch(), log.refetch()]);
    } finally {
      setPulling(false);
    }
  };

  const status = health.isPending
    ? 'Checking...'
    : health.data?.status === 'ok'
      ? 'Connected'
      : "Can't reach it";

  const runTidy = async () => {
    if (tidy.isPending) return;
    setTidyResult(null);
    try {
      const did = await tidy.mutateAsync();
      setTidyResult({ kind: 'done', did });
    } catch (err) {
      const e = toAppError(err);
      if (e.kind === 'auth') return;
      setTidyResult({
        kind: 'error',
        message:
          e.kind === 'aiOff' ? AI_OFF_TEXT : e.kind === 'offline' ? "Can't reach your server. Try again." : 'The server had a problem. Try again in a moment.',
      });
    }
  };

  const runRetry = async () => {
    if (retry.isPending) return;
    try {
      const { requeued } = await retry.mutateAsync();
      toast.show(
        requeued === 0
          ? 'No notes had failed.'
          : `${plural(requeued, 'note')} will be tried again.`,
      );
    } catch (err) {
      const e = toAppError(err);
      if (e.kind === 'auth') return;
      toast.show(e.kind === 'offline' ? "Can't reach your server." : 'The server had a problem. Try again in a moment.');
    }
  };

  const doSignOut = async () => {
    haptics.impactLight();
    setSigningOut(true);
    await signOut();
    router.replace('/setup');
  };

  const version = Constants.expoConfig?.version ?? '1.0.0';
  const build = Constants.expoConfig?.ios?.buildNumber ?? Constants.nativeBuildVersion ?? null;
  const tokenShown = token ? `••••${token.slice(-4)}` : 'Not set';

  return (
    <Screen
      scroll
      scrollRef={scrollRef}
      edges={['bottom']}
      refreshing={pulling}
      onRefresh={refresh}
    >
      <Group title={via === 'account' ? 'Account' : 'Server'}>
        <ListRow
          title="Address"
          subtitle={
            <Text variant="subhead" tone="muted" selectable>
              {server ?? 'Not set'}
            </Text>
          }
          accessibilityLabel={`Address, ${server ?? 'not set'}`}
        />
        {via === 'account' ? (
          <ListRow
            title="Signed in as"
            subtitle={
              <Text variant="subhead" tone="muted" selectable>
                {account ?? 'Your account'}
              </Text>
            }
            accessibilityLabel={`Signed in as ${account ?? 'your account'}`}
          />
        ) : (
          <ListRow
            title="Token"
            right={
              <Text variant="callout" tone="muted">
                {tokenShown}
              </Text>
            }
            accessibilityLabel={token ? `Token ending in ${token.slice(-4)}` : 'Token not set'}
          />
        )}
        <ListRow
          title="Status"
          separator={false}
          onPress={() => void health.refetch()}
          accessibilityHint="Checks again"
          right={
            <View style={styles.status}>
              {health.isPending ? (
                <ActivityIndicator size="small" color={t.colors.textMuted} />
              ) : (
                <Icon
                  name={health.data?.status === 'ok' ? 'checkmark-circle' : 'cloud-offline-outline'}
                  size={16}
                  color={health.data?.status === 'ok' ? t.colors.success : t.colors.warning}
                />
              )}
              <Text variant="callout" tone="muted">
                {status}
              </Text>
            </View>
          }
          accessibilityLabel={`Status, ${status}`}
        />
      </Group>
      <Text variant="footnote" tone="faint" style={styles.hint}>
        {via === 'account' ? 'To use another account, sign out below.' : 'To use another server or token, sign out below.'}
      </Text>

      <Group title="The assistant">
        <ListRow
          title={tidy.isPending ? 'Tidying...' : 'Tidy now'}
          titleTone="accent"
          subtitle="Tidies tags and fixes misfiled pages. Merges always wait for your yes."
          left={<Icon name="color-wand-outline" size={20} color={t.colors.accent} />}
          right={tidy.isPending ? <ActivityIndicator size="small" color={t.colors.textMuted} /> : null}
          onPress={runTidy}
          disabled={tidy.isPending}
          accessibilityLabel={tidy.isPending ? 'Tidying' : 'Tidy now'}
        />
        {tidyResult ? (
          <View style={[styles.result, { borderBottomWidth: t.sizes.hairline, borderBottomColor: t.colors.border }]} accessibilityLiveRegion="polite">
            {tidyResult.kind === 'error' ? (
              <Text variant="subhead" tone="danger">
                {tidyResult.message}
              </Text>
            ) : tidyResult.did.length === 0 ? (
              <Text variant="subhead" tone="muted">
                Nothing needed tidying.
              </Text>
            ) : (
              tidyResult.did.map((d, i) => (
                <View key={i} style={styles.didRow}>
                  <Icon name="checkmark-circle" size={16} color={t.colors.success} style={styles.didIcon} />
                  <Text variant="subhead" style={styles.flex}>
                    {d}
                  </Text>
                </View>
              ))
            )}
          </View>
        ) : null}
        <ListRow
          title="Try failed notes again"
          titleTone="accent"
          left={<Icon name="refresh-outline" size={20} color={t.colors.accent} />}
          right={retry.isPending ? <ActivityIndicator size="small" color={t.colors.textMuted} /> : null}
          onPress={runRetry}
          disabled={retry.isPending}
          separator={false}
        />
      </Group>

      <AgentLog log={log} />

      <Group title="About">
        <ListRow title="Version" separator={false} right={<Text variant="callout" tone="muted">{build ? `${version} (${build})` : version}</Text>} />
      </Group>

      <View style={{ marginTop: t.spacing.section }}>
        {confirmSignOut ? (
          <ConfirmBar
            destructive
            question={via === 'account' ? 'Sign out?' : 'Sign out of this server?'}
            detail={via === 'account' ? 'Your notes stay saved. Sign in again with Apple, Google or email.' : 'Your notes stay on the server.'}
            confirmLabel="Sign out"
            cancelLabel="Cancel"
            busy={signingOut ? 'confirm' : false}
            onConfirm={doSignOut}
            onCancel={() => setConfirmSignOut(false)}
          />
        ) : (
          <Card padded={false} style={{ paddingHorizontal: t.spacing.lg }}>
            <ListRow
              title="Sign out"
              titleTone="danger"
              separator={false}
              onPress={() => {
                haptics.impactLight();
                setConfirmSignOut(true);
              }}
            />
          </Card>
        )}
      </View>
    </Screen>
  );
}

/** A titled group of rows on a card. */
function Group({ title, children, right }: { title: string; children: ReactNode; right?: ReactNode }) {
  const t = useTheme();
  return (
    <Section title={title} right={right}>
      <Card padded={false} style={{ paddingHorizontal: t.spacing.lg }}>
        {children}
      </Card>
    </Section>
  );
}

function AgentLog({ log }: { log: ReturnType<typeof useAgentLog> }) {
  const t = useTheme();
  const [all, setAll] = useState(false);
  const items = log.data ?? [];
  const shown = all ? items : items.slice(0, LOG_SHOWN);
  let body: ReactNode;
  if (log.isPending) {
    body = <Skeleton variant="row" count={3} />;
  } else if (log.isError && !log.data) {
    body = <ErrorState error={log.error} onRetry={() => void log.refetch()} compact />;
  } else if (items.length === 0) {
    body = (
      <Text variant="subhead" tone="muted" style={styles.logEmpty}>
        Nothing yet. Once a day it tidies tags and fixes misfiled pages, and lists what it did here.
      </Text>
    );
  } else {
    body = (
      <>
        {shown.map((entry, i) => (
          <ListRow
            key={`${entry.created_at}-${i}`}
            title={
              <Text variant="subhead" selectable>
                {entry.text}
              </Text>
            }
            subtitle={
              <Text variant="footnote" tone="faint">
                {formatTime(entry.created_at)}
              </Text>
            }
            separator={i < shown.length - 1 || (!all && items.length > LOG_SHOWN)}
          />
        ))}
        {!all && items.length > LOG_SHOWN ? (
          <ListRow
            title={`Show all ${items.length}`}
            titleTone="accent"
            separator={false}
            onPress={() => setAll(true)}
          />
        ) : null}
      </>
    );
  }
  return (
    <Section title="What the assistant did on its own">
      <Card padded={false} style={{ paddingHorizontal: t.spacing.lg }}>
        {body}
      </Card>
    </Section>
  );
}

const styles = StyleSheet.create({
  status: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  hint: { marginTop: 8, paddingHorizontal: 4 },
  result: { paddingVertical: 10, gap: 8 },
  didRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  didIcon: { marginTop: 2 },
  logEmpty: { paddingVertical: 14 },
  flex: { flex: 1, minWidth: 0 },
});
