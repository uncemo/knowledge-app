import { useMemo, useState } from 'react';
import { FlatList, RefreshControl, StyleSheet, View } from 'react-native';
import { Stack } from 'expo-router';
import { useTags } from '@/src/api/hooks';
import type { TagCount } from '@/src/api/types';
import { EmptyState, ErrorState, ListRow, OfflinePill, Screen, SearchField, Skeleton, Text } from '@/src/components/ui';
import { toAppError } from '@/src/lib/errors';
import { openTag } from '@/src/lib/nav';
import { useOffline } from '@/src/lib/network';
import { plural, splitTag } from '@/src/lib/text';
import { useTheme } from '@/src/theme';

/** "3 pages · 2 notes" (zero parts left out). Tags only on lines say how many lines instead. */
function countsOf(tag: TagCount): string {
  const parts = [tag.things ? plural(tag.things, 'page') : '', tag.entries ? plural(tag.entries, 'note') : ''].filter(Boolean);
  if (!parts.length && tag.lines) parts.push(plural(tag.lines, 'line'));
  return parts.join(' · ');
}

/** Every tag, A to Z as served, with a client-side filter (DESIGN.md 4.7). */
export default function TagsScreen() {
  const t = useTheme();
  const tags = useTags();
  const offline = useOffline();
  const [text, setText] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const q = text.trim().replace(/^#/, '').toLowerCase();

  const shown = useMemo(() => {
    const all = tags.data ?? [];
    return q ? all.filter((x) => x.name.toLowerCase().includes(q)) : all;
  }, [tags.data, q]);

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await tags.refetch();
    } finally {
      setRefreshing(false);
    }
  };

  const err = tags.error && !tags.data ? toAppError(tags.error) : null;

  return (
    <Screen edges={[]}>
      <Stack.Screen options={{ title: 'Tags', headerRight: offline && tags.data ? () => <OfflinePill /> : undefined }} />
      {tags.data?.length ? (
        <SearchField value={text} onChangeText={setText} placeholder="Find a tag" style={{ marginTop: t.spacing.sm }} />
      ) : null}
      {tags.isPending ? (
        <Skeleton variant="row" count={10} style={{ marginTop: t.spacing.sm }} />
      ) : err ? (
        <ErrorState error={err} onRetry={() => void tags.refetch()} />
      ) : (
        <FlatList
          data={shown}
          keyExtractor={(item) => item.name}
          renderItem={({ item }) => <TagRow tag={item} />}
          ListEmptyComponent={
            tags.data?.length ? (
              <EmptyState icon="pricetags-outline" title={`No tag called "${text.trim()}".`} compact />
            ) : (
              <EmptyState icon="pricetags-outline" title="No tags yet." body="Tags are added as notes are filed." />
            )
          }
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={t.colors.textMuted} />}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={styles.content}
          style={styles.list}
        />
      )}
    </Screen>
  );
}

function TagRow({ tag }: { tag: TagCount }) {
  const { parent, leaf } = splitTag(tag.name);
  const counts = countsOf(tag);
  return (
    <ListRow
      onPress={() => openTag(tag.name)}
      chevron
      accessibilityLabel={`Tag ${tag.name}${counts ? `, ${counts}` : ''}`}
      accessibilityHint="Opens the tag"
      title={
        <View>
          <Text variant="callout" numberOfLines={1}>
            #{parent ? <Text variant="callout" tone="faint">{parent}</Text> : null}
            <Text variant="callout" style={parent ? styles.leaf : undefined}>
              {leaf}
            </Text>
          </Text>
        </View>
      }
      subtitle={counts || undefined}
    />
  );
}

const styles = StyleSheet.create({
  list: { flex: 1, marginTop: 4 },
  content: { paddingBottom: 48 },
  leaf: { fontWeight: '600' },
});
