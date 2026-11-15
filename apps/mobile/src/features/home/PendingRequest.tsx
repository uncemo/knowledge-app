import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { SuggestionOut } from '@/src/api/types';
import { useDecideSuggestion, useSuggestions } from '@/src/api/hooks';
import { ConfirmBar, Icon, Text } from '@/src/components/ui';
import { haptics } from '@/src/lib/haptics';
import { toAppError } from '@/src/lib/errors';
import { useTheme } from '@/src/theme';
import type { Decision } from './types';

const COPY = {
  aiOff: "The assistant isn't set up yet, so this can't be done now. It is waiting in Suggestions.",
  offline: "Can't reach your server. Try again.",
  server: 'The server had a problem. Try again in a moment.',
  gone: 'Already decided.',
  kept: 'Left as it is.',
};

const LIST_OPTS = { limit: 200 } as const;

function labels(kind: string) {
  if (kind === 'duplicate') return { yes: 'Yes, merge', done: 'Merged.', destructive: true };
  if (kind === 'delete') return { yes: 'Yes, delete', done: 'Deleted.', destructive: true };
  return { yes: 'Yes', done: 'Done.', destructive: false };
}

/**
 * A merge or delete the agent wants to do, answered with Yes / No (rule 22: never by sending
 * "yes" as a message). Shown as done only after the server returned 200 (rule 4).
 */
export function PendingRequest({
  suggestion,
  decided,
  onDecided,
}: {
  suggestion: SuggestionOut;
  decided?: Decision;
  onDecided: (d: Decision) => void;
}) {
  const t = useTheme();
  const decide = useDecideSuggestion();
  const [busy, setBusy] = useState<false | 'confirm' | 'cancel'>(false);
  const [error, setError] = useState<string | null>(null);
  const [hideConfirm, setHideConfirm] = useState(false);
  const [gone, setGone] = useState(false);
  const l = labels(suggestion.kind);
  // The same request can be answered elsewhere (Suggestions, or by telling the agent). It is
  // still open only while it is in the New or Saved list; the same keys as the tab badge and
  // the Suggestions screen, so no extra requests.
  const pendingList = useSuggestions('pending', LIST_OPTS);
  const savedList = useSuggestions('saved', LIST_OPTS);
  const isOpen = (pending?: SuggestionOut[], saved?: SuggestionOut[]) =>
    !pending || !saved || pending.some((x) => x.id === suggestion.id) || saved.some((x) => x.id === suggestion.id);
  // Only lists read after this request appeared count; older ones do not know it yet.
  const [shownAt] = useState(() => Date.now());
  const fresh = (q: typeof pendingList) => q.isSuccess && !q.isFetching && q.dataUpdatedAt >= shownAt;
  const decidedElsewhere = !busy && fresh(pendingList) && fresh(savedList) && !isOpen(pendingList.data, savedList.data);
  const refetchPending = pendingList.refetch;
  const refetchSaved = savedList.refetch;
  useEffect(() => {
    void refetchPending();
    void refetchSaved();
  }, [refetchPending, refetchSaved]);

  if (decided || gone || decidedElsewhere) {
    const text = gone ? COPY.gone : decided === 'yes' ? l.done : COPY.kept;
    return (
      <View style={[styles.done, { backgroundColor: t.colors.surfaceAlt, borderRadius: t.radii.md }]} accessibilityLiveRegion="polite">
        <Icon name="checkmark-circle" size={18} color={t.colors.success} />
        <Text variant="subhead" style={styles.flex}>
          {text}
        </Text>
      </View>
    );
  }

  const run = async (decision: Decision) => {
    if (busy) return;
    haptics.impactLight();
    setBusy(decision === 'yes' ? 'confirm' : 'cancel');
    setError(null);
    try {
      // Check again right before acting, so a request declined elsewhere is never carried out.
      const [p, sv] = await Promise.all([pendingList.refetch(), savedList.refetch()]);
      if (p.isSuccess && sv.isSuccess && !isOpen(p.data, sv.data)) {
        setGone(true);
        return;
      }
      await decide.mutateAsync({ id: suggestion.id, decision: decision === 'yes' ? 'accept' : 'dismiss', refreshList: true });
      if (decision === 'yes') haptics.success();
      onDecided(decision);
    } catch (err) {
      const e = toAppError(err);
      if (e.kind === 'notFound') setGone(true);
      else if (e.kind === 'conflict') {
        setError(e.message);
        setHideConfirm(true);
      } else if (e.kind === 'aiOff') setError(COPY.aiOff);
      else if (e.kind === 'offline') setError(COPY.offline);
      else if (e.kind !== 'auth') setError(COPY.server);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ConfirmBar
      question={suggestion.title}
      detail={suggestion.body}
      confirmLabel={l.yes}
      cancelLabel="No"
      destructive={l.destructive}
      busy={busy}
      error={error}
      hideConfirm={hideConfirm}
      onConfirm={() => void run('yes')}
      onCancel={() => void run('no')}
    />
  );
}

const styles = StyleSheet.create({
  done: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12 },
  flex: { flex: 1 },
});
