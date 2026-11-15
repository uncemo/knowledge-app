import { useEffect, useState, type ReactElement } from 'react';
import { ActivityIndicator, FlatList, RefreshControl, StyleSheet, useWindowDimensions, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useRunSuggestions, useSuggestions, type SuggestionOut } from '@/src/api';
import {
  AiBanner,
  Button,
  EmptyState,
  ErrorState,
  Header,
  IconButton,
  Screen,
  Segmented,
  Skeleton,
  SuggestionCard,
  useListContentStyle,
  useToast,
} from '@/src/components/ui';
import { toAppError } from '@/src/lib';
import { useTheme } from '@/src/theme';

type Tab = 'pending' | 'saved';

/** Same key as the tab badge (usePendingCount), so both read one request. */
const LIST_OPTS = { limit: 200 } as const;

/** Suggestions (DESIGN.md 4.10): ideas, connections, possible duplicates, delete requests. */
export default function SuggestionsScreen() {
  const t = useTheme();
  const toast = useToast();
  const { width } = useWindowDimensions();
  const contentStyle = useListContentStyle();
  const { tab: tabParam } = useLocalSearchParams<{ tab?: string }>();
  const [tab, setTab] = useState<Tab>(tabParam === 'saved' ? 'saved' : 'pending');
  // Opened with a tab from elsewhere (a note's "Suggestions it raised"): show that list, once.
  const [seenParam, setSeenParam] = useState(tabParam);
  if (tabParam !== seenParam) {
    setSeenParam(tabParam);
    if (tabParam === 'saved' || tabParam === 'pending') setTab(tabParam);
  }
  useEffect(() => {
    if (tabParam) router.setParams({ tab: undefined });
  }, [tabParam]);
  const pending = useSuggestions('pending', LIST_OPTS);
  const saved = useSuggestions('saved', LIST_OPTS);
  const list = tab === 'pending' ? pending : saved;
  const run = useRunSuggestions();
  const [pulling, setPulling] = useState(false);

  const lookForNew = async () => {
    if (run.isPending) return;
    try {
      const found = await run.mutateAsync();
      setTab('pending');
      toast.show(
        found.length === 0 ? 'Nothing new this time.' : found.length === 1 ? 'Found 1 new one.' : `Found ${found.length} new ones.`,
      );
    } catch (err) {
      const e = toAppError(err);
      if (e.kind === 'auth') return;
      toast.show(
        e.kind === 'aiOff'
          ? "The assistant isn't set up on your server yet."
          : e.kind === 'offline'
            ? "Can't reach your server."
            : 'The server had a problem. Try again in a moment.',
      );
    }
  };

  const refresh = async () => {
    setPulling(true);
    try {
      await list.refetch();
    } finally {
      setPulling(false);
    }
  };

  // On narrow phones the title needs the room: the button becomes an icon.
  const lookButton = width < 400 ? (
    run.isPending ? (
      <View style={styles.iconSpin} accessibilityLabel="Looking for new ones">
        <ActivityIndicator size="small" color={t.colors.textMuted} />
      </View>
    ) : (
      <IconButton icon="sparkles-outline" tone="accent" accessibilityLabel="Look for new ones" onPress={lookForNew} />
    )
  ) : (
    <Button
      label={run.isPending ? 'Looking...' : 'Look for new ones'}
      icon="sparkles-outline"
      variant="secondary"
      size="sm"
      loading={run.isPending}
      onPress={lookForNew}
      style={{ marginRight: 10 }}
    />
  );

  const data: SuggestionOut[] = list.data ?? [];
  let empty: ReactElement | null = null;
  if (list.isPending) {
    empty = <Skeleton variant="card" count={3} />;
  } else if (list.isError && !list.data) {
    empty = <ErrorState error={list.error} onRetry={() => void list.refetch()} />;
  } else if (tab === 'pending') {
    empty = (
      <EmptyState
        icon="sparkles-outline"
        title="Nothing to decide"
        body="Ideas and connections appear here as your map grows."
        action={{ label: run.isPending ? 'Looking...' : 'Look for new ones', onPress: lookForNew, icon: 'sparkles-outline' }}
      />
    );
  } else {
    empty = <EmptyState icon="bookmark-outline" title="Nothing saved" body="Save a suggestion to come back to it." />;
  }

  return (
    <Screen padded={false}>
      <View style={[contentStyle, styles.top]}>
        <Header title="Suggestions" right={lookButton} below={<AiBanner />} />
        <Segmented<Tab>
          options={[
            { value: 'pending', label: 'New' },
            { value: 'saved', label: 'Saved' },
          ]}
          value={tab}
          onChange={setTab}
          style={{ marginBottom: t.spacing.md }}
        />
      </View>
      <FlatList
        // A fresh list per tab, so a card's local state never carries over.
        key={tab}
        data={data}
        keyExtractor={(s) => s.id}
        renderItem={({ item }) => <SuggestionCard suggestion={item} showSave={tab === 'pending'} />}
        ItemSeparatorComponent={Gap}
        ListEmptyComponent={empty}
        contentContainerStyle={[contentStyle, { paddingTop: t.spacing.xs }]}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={pulling} onRefresh={refresh} tintColor={t.colors.textMuted} />}
      />
    </Screen>
  );
}

function Gap() {
  return <View style={styles.gap} />;
}

const styles = StyleSheet.create({
  top: { paddingBottom: 0 },
  gap: { height: 12 },
  iconSpin: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
});
