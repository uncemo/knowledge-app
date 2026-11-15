import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, RefreshControl, StyleSheet, View, type TextInput } from 'react-native';
import { router, useIsFocused, useLocalSearchParams } from 'expo-router';
import type { EntryDetail } from '@/src/api/types';
import { useQueryClient, type InfiniteData, type QueryClient } from '@tanstack/react-query';
import { api } from '@/src/api/endpoints';
import { ENTRIES_PAGE, keys, useEntries } from '@/src/api/hooks';
import { AiBanner, EmptyState, EntryRow, ErrorState, Header, IconButton, Screen, Skeleton, Text } from '@/src/components/ui';
import { useAiStatus } from '@/src/lib/aiStatus';
import { openSettings } from '@/src/lib/nav';
import { useTheme } from '@/src/theme';
import { Composer } from './Composer';
import { getDraft, restoreDraft, setDraftText } from './draft';
import { FadeIn } from './FadeIn';
import { FailedNotes } from './FailedNotes';
import { clearTurns, useTurns } from './turns';
import { TurnCard } from './TurnCard';
import type { Attachment } from './types';
import { useSend } from './useSend';

const FEED_POLL_MS = 10_000;
const FEED_POLL_MAX_MS = 5 * 60_000;

/** Home (DESIGN.md 4.1): the one box, this conversation, and recent notes. */
export function HomeScreen() {
  const t = useTheme();
  const inputRef = useRef<TextInput>(null);
  const turns = useTurns();
  const { send, sendAttachment, retryTurn, saveTurnAsNote, busy, sendingIds, boxError } = useSend();
  const feed = useEntries();
  const entries = useMemo(() => feed.data?.pages.flat() ?? [], [feed.data]);
  const newestFirst = useMemo(() => turns.slice().reverse(), [turns]);

  useFeedPolling(entries);
  usePrefill(inputRef);

  const failed = entries.filter((e) => e.status === 'failed').length;
  const firstLoad = feed.isPending;
  const feedError = feed.isError && !entries.length;
  const isEmpty = !firstLoad && !feed.isError && entries.length === 0 && turns.length === 0;

  const onVoice = useCallback((a: Attachment) => void sendAttachment(a), [sendAttachment]);
  const [refreshing, setRefreshing] = useState(false);
  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await feed.refetch();
    } finally {
      setRefreshing(false);
    }
  }, [feed]);

  const header = (
    <View>
      {newestFirst.length ? (
        <View style={{ marginTop: t.spacing.section, gap: t.spacing.md }}>
          <Text variant="headline" accessibilityRole="header">
            This conversation
          </Text>
          {newestFirst.map((turn) => (
            <FadeIn key={turn.id}>
              <TurnCard turn={turn} actions={{ onRetry: retryTurn, onSaveAsNote: saveTurnAsNote, busy }} />
            </FadeIn>
          ))}
        </View>
      ) : null}

      {isEmpty ? (
        <EmptyState
          icon="sparkles-outline"
          title="Start with anything"
          body="Write a thought, who you met, an idea, or a question. Add a photo, a PDF or a voice note. It will be filed for you."
        />
      ) : (
        <View style={{ marginTop: t.spacing.section, marginBottom: t.spacing.xs }}>
          <Text variant="headline" accessibilityRole="header" style={{ marginBottom: t.spacing.sm }}>
            Recent
          </Text>
          <FailedNotes count={failed} />
          {firstLoad ? <Skeleton variant="row" count={3} /> : null}
          {feedError ? <ErrorState error={feed.error} onRetry={() => void feed.refetch()} compact /> : null}
        </View>
      )}
    </View>
  );

  return (
    <Screen edges={['top']}>
      <View style={styles.top}>
        <Header
          title="Knowledge"
          right={
            <>
              {turns.length && !busy ? (
                <IconButton icon="create-outline" accessibilityLabel="New conversation" onPress={clearTurns} />
              ) : null}
              <IconButton icon="settings-outline" accessibilityLabel="Settings" onPress={openSettings} />
            </>
          }
          below={<AiBanner />}
        />
        <Composer inputRef={inputRef} busy={busy} sendingIds={sendingIds} error={boxError} onSend={() => void send()} onVoice={onVoice} />
      </View>
      <FlatList
        data={entries}
        keyExtractor={(e) => e.id}
        renderItem={({ item }) => <EntryRow entry={item} />}
        ListHeaderComponent={header}
        ListFooterComponent={
          feed.isFetchingNextPage ? (
            <ActivityIndicator style={{ marginVertical: t.spacing.lg }} color={t.colors.textMuted} />
          ) : null
        }
        onEndReached={() => {
          if (feed.hasNextPage && !feed.isFetchingNextPage) void feed.fetchNextPage();
        }}
        onEndReachedThreshold={0.6}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={t.colors.textMuted} />}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{ paddingBottom: t.spacing.xxxl }}
        style={styles.list}
      />
    </Screen>
  );
}

/**
 * Keep the feed's statuses fresh while notes are being filed: every 10 s while Home is on
 * screen and a loaded note is filing (or was saved in the last 5 minutes and the assistant is
 * not known to be off). Stops after 5 minutes (rule 18), and starts again whenever the set of
 * filing notes changes (a new note was sent).
 * Each poll reads only the newest page and updates those notes in place, so a long scrolled
 * feed is not read again every 10 s. If that page holds a note the feed does not have yet,
 * or a filing note is further down, the whole feed is read once.
 */
function useFeedPolling(entries: EntryDetail[]) {
  const qc = useQueryClient();
  const focused = useIsFocused();
  const { unavailable } = useAiStatus();
  const [now, setNow] = useState(() => Date.now());
  const filing = entries.filter(
    (e) =>
      e.status === 'processing' ||
      (e.status === 'pending' && !unavailable && now - new Date(e.created_at).getTime() < FEED_POLL_MAX_MS),
  );
  const filingKey = filing.map((e) => e.id).join(',');
  const startedAt = useRef<number | null>(null);
  useEffect(() => {
    if (!focused || !filingKey) {
      startedAt.current = null;
      return;
    }
    startedAt.current = Date.now();
    const filingIds = filingKey.split(',');
    const timer = setInterval(() => {
      if (startedAt.current !== null && Date.now() - startedAt.current > FEED_POLL_MAX_MS) {
        clearInterval(timer);
        return;
      }
      setNow(Date.now());
      void pollNewestPage(qc, filingIds);
    }, FEED_POLL_MS);
    return () => clearInterval(timer);
  }, [focused, filingKey, qc]);
}

async function pollNewestPage(qc: QueryClient, filingIds: string[]): Promise<void> {
  let fresh: EntryDetail[];
  try {
    fresh = await api.entries({ limit: ENTRIES_PAGE, offset: 0 });
  } catch {
    return; // the next tick tries again; the Offline pill already says why
  }
  const cached = qc.getQueryData<InfiniteData<EntryDetail[], number>>(keys.entries());
  if (!cached) return;
  const known = new Set(cached.pages.flat().map((e) => e.id));
  const byId = new Map(fresh.map((e) => [e.id, e]));
  const newNote = fresh.some((e) => !known.has(e.id));
  const filingFurtherDown = filingIds.some((id) => !byId.has(id));
  if (newNote || filingFurtherDown) {
    void qc.invalidateQueries({ queryKey: keys.entries() });
    return;
  }
  qc.setQueryData<InfiniteData<EntryDetail[], number>>(keys.entries(), (d) =>
    d ? { ...d, pages: d.pages.map((page) => page.map((e) => byId.get(e.id) ?? e)) } : d,
  );
}

/**
 * "Tell the agent about this": Home opens with `prefill`. Empty box: set it and focus with
 * the cursor at the end; otherwise add it on a new line. The param is cleared after use.
 */
function usePrefill(inputRef: React.RefObject<TextInput | null>) {
  const { prefill } = useLocalSearchParams<{ prefill?: string }>();
  useEffect(() => {
    void restoreDraft();
  }, []);
  useEffect(() => {
    if (!prefill) return;
    let alive = true;
    void restoreDraft().then(() => {
      if (!alive) return;
      const cur = getDraft().text;
      setDraftText(cur.trim() ? `${cur.replace(/\s+$/, '')}\n${prefill}` : prefill);
      router.setParams({ prefill: undefined });
      setTimeout(() => inputRef.current?.focus(), 250);
    });
    return () => {
      alive = false;
    };
  }, [prefill, inputRef]);
}

const styles = StyleSheet.create({
  top: { zIndex: 1 },
  list: { flex: 1 },
});
