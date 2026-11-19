import { useEffect, useMemo, useState } from 'react';
import { FlatList, RefreshControl, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import type { ThingSummary } from '@/src/api/types';
import {
  EmptyState,
  ErrorState,
  FilterChips,
  Header,
  IconButton,
  ObjectRow,
  Screen,
  SearchField,
  Section,
  Skeleton,
  Text,
} from '@/src/components/ui';
import { formatDate } from '@/src/lib/dates';
import { toAppError } from '@/src/lib/errors';
import { withoutDays } from '@/src/lib/kinds';
import { openTags } from '@/src/lib/nav';
import { useDebouncedValue } from '@/src/lib/useDebouncedValue';
import { useTheme } from '@/src/theme';
import { useAlsoFound, useBrowseList, useDatesOf } from '@/src/features/browse/hooks';
import {
  BROWSE_FILTERS,
  emptyFilterText,
  filterClient,
  filterParams,
  type BrowseFilter,
} from '@/src/features/browse/logic';
import { PhotoGrid } from '@/src/features/browse/PhotoGrid';

const PAGE = 50;
const OTHER_PAGE = 200;
const ALSO_FOUND_MAX = 20;
/** "Other" is filtered on the client: keep loading pages until there is something to show. */
const OTHER_MIN_SHOWN = 30;

/** Search and lists by type (DESIGN.md 4.4). Days are never listed. */
export default function BrowseScreen() {
  const t = useTheme();
  const [text, setText] = useState('');
  const [filter, setFilter] = useState<BrowseFilter>('main');
  const q = useDebouncedValue(text.trim(), 250);
  const searching = q.length > 0;

  const params = filterParams(filter, q);
  const list = useBrowseList(params, filter === 'other' ? OTHER_PAGE : PAGE);
  const alsoFound = useAlsoFound(q, ALSO_FOUND_MAX * 2, searching && filter === 'main');

  const items = useMemo(() => filterClient(filter, list.data?.pages.flat() ?? []), [filter, list.data]);
  const also = useMemo(
    () => (searching && filter === 'main' ? withoutDays(alsoFound.data ?? []).slice(0, ALSO_FOUND_MAX) : []),
    [searching, filter, alsoFound.data],
  );

  const wantDates =
    filter === 'event' || filter === 'talk' || also.some((x) => x.type === 'event' || x.type === 'talk');
  const dates = useDatesOf(wantDates);

  // "Other" drops core types on the client; fetch on while a page held only those.
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = list;
  useEffect(() => {
    if (filter === 'other' && hasNextPage && !isFetchingNextPage && items.length < OTHER_MIN_SHOWN) {
      void fetchNextPage();
    }
  }, [filter, hasNextPage, isFetchingNextPage, items.length, fetchNextPage]);

  const [refreshing, setRefreshing] = useState(false);
  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([list.refetch(), searching && filter === 'main' ? alsoFound.refetch() : null]);
    } finally {
      setRefreshing(false);
    }
  };

  const subtitleFor = (thing: ThingSummary) => {
    if (thing.type !== 'event' && thing.type !== 'talk') return undefined;
    const day = dates.get(thing.id);
    const line = [day ? formatDate(day) : '', thing.summary ?? ''].filter(Boolean).join(' · ');
    return line ? (
      <Text variant="subhead" tone="muted" numberOfLines={1}>
        {line}
      </Text>
    ) : undefined;
  };

  const row = (thing: ThingSummary, hideBadge: boolean) => (
    <ObjectRow key={thing.id} thing={thing} subtitle={subtitleFor(thing)} hideBadge={hideBadge || thing.is_agent} />
  );

  const loading = list.isPending;
  const settled = !loading && !list.isFetchingNextPage && !(filter === 'other' && hasNextPage);
  const listError = list.error && !list.data ? toAppError(list.error) : null;
  const nothing = settled && !listError && items.length === 0 && also.length === 0 && !(searching && filter === 'main' && alsoFound.isPending);

  let empty: React.ReactNode = null;
  if (nothing) {
    if (searching)
      empty = (
        <EmptyState
          icon="search-outline"
          title={`Nothing called "${q}".`}
          body="Try a shorter name, or ask on the Ask tab."
          action={{ label: 'Ask instead', icon: 'chatbubble-ellipses-outline', onPress: () => router.navigate('/ask') }}
        />
      );
    else if (filter === 'main')
      empty = <EmptyState icon="search-outline" title="Nothing here yet" body="Pages appear as you add notes on Home." />;
    else empty = <EmptyState icon="search-outline" title={emptyFilterText(filter)} />;
  }

  const footer = (
    <View>
      {list.isFetchingNextPage ? <Skeleton variant={filter === 'photo' ? 'tile' : 'row'} count={filter === 'photo' ? 3 : 2} /> : null}
      {also.length && (!hasNextPage || items.length === 0) ? (
        <Section title="Also found" items={also} renderItem={(thing) => row(thing, false)} />
      ) : null}
    </View>
  );

  const refresh = <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={t.colors.textMuted} />;
  const onEnd = () => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  };

  return (
    <Screen>
      <Header
        title="Browse"
        right={<IconButton icon="pricetags-outline" onPress={openTags} accessibilityLabel="All tags" />}
      />
      <SearchField value={text} onChangeText={setText} placeholder="Search names" />
      <FilterChips
        options={BROWSE_FILTERS}
        value={filter}
        onChange={(v) => setFilter(v as BrowseFilter)}
        style={{ marginTop: t.spacing.sm }}
      />
      {loading ? (
        <View style={{ marginTop: t.spacing.sm }}>
          {filter === 'photo' ? <Skeleton variant="tile" count={9} /> : <Skeleton variant="row" count={8} />}
        </View>
      ) : listError ? (
        <ErrorState error={listError} onRetry={() => void list.refetch()} />
      ) : filter === 'photo' ? (
        <FlatList
          key="photos"
          data={[0]}
          keyExtractor={() => 'grid'}
          renderItem={() => (items.length ? <PhotoGrid photos={items} /> : null)}
          ListEmptyComponent={null}
          ListFooterComponent={<>{footer}{empty}</>}
          onEndReached={onEnd}
          onEndReachedThreshold={0.5}
          refreshControl={refresh}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={styles.content}
          style={styles.list}
        />
      ) : (
        <FlatList
          key="rows"
          data={items}
          keyExtractor={(item) => item.id}
          renderItem={({ item }) => row(item, filter !== 'main' && filter !== 'other')}
          ListEmptyComponent={<>{empty}</>}
          ListFooterComponent={footer}
          onEndReached={onEnd}
          onEndReachedThreshold={0.5}
          refreshControl={refresh}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={styles.content}
          style={styles.list}
        />
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  list: { flex: 1, marginTop: 4 },
  content: { paddingBottom: 48 },
});
