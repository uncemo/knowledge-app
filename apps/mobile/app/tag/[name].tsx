import { useMemo, useState } from 'react';
import { View } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useTag } from '@/src/api/hooks';
import {
  Button,
  ChipRow,
  EmptyState,
  EntryRow,
  ErrorState,
  LineRow,
  ObjectRow,
  OfflinePill,
  Screen,
  Section,
  Skeleton,
  TagChip,
} from '@/src/components/ui';
import { toAppError } from '@/src/lib/errors';
import { withoutDays } from '@/src/lib/kinds';
import { openTags } from '@/src/lib/nav';
import { useOffline } from '@/src/lib/network';
import { useTheme } from '@/src/theme';

const LIMIT = 10;

/** One tag: its pages, lines and notes, and the tags often seen with it (DESIGN.md 4.6). */
export default function TagScreen() {
  const t = useTheme();
  const params = useLocalSearchParams<{ name: string | string[] }>();
  const name = (Array.isArray(params.name) ? params.name.join('/') : (params.name ?? '')).replace(/^#/, '');
  const tag = useTag(name || undefined);
  const offline = useOffline();
  const [refreshing, setRefreshing] = useState(false);

  const err = tag.error ? toAppError(tag.error) : null;
  const gone = err?.kind === 'notFound';
  const data = gone ? undefined : tag.data;

  // Main pages first, then attached; days never (rule 10). Server order (by name) kept inside each.
  const pages = useMemo(() => {
    const list = withoutDays(data?.things ?? []);
    return [...list.filter((x) => x.main), ...list.filter((x) => !x.main)];
  }, [data]);
  const lines = data?.lines ?? [];
  const empty = !!data && !pages.length && !lines.length && !data.entries.length;

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await tag.refetch();
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <Screen edges={[]} scroll refreshing={refreshing} onRefresh={data ? onRefresh : undefined}>
      <Stack.Screen options={{ title: `#${name}`, headerRight: offline && data ? () => <OfflinePill /> : undefined }} />
      {data ? (
        <>
          {empty ? <EmptyState icon="pricetag-outline" title="Nothing has this tag right now." /> : null}
          <Section
            title="Pages"
            items={pages}
            limit={LIMIT}
            renderItem={(thing) => <ObjectRow key={thing.id} thing={thing} />}
          />
          <Section
            title="Lines"
            items={lines}
            limit={LIMIT}
            renderItem={(line) => <LineRow key={line.id} line={line} showTags={false} />}
          />
          <Section
            title="Notes"
            items={data.entries}
            limit={LIMIT}
            renderItem={(entry) => <EntryRow key={entry.id} entry={entry} />}
          />
          {data.related.length ? (
            <Section title="Often with" count={data.related.length}>
              <ChipRow>
                {data.related.map((r) => (
                  <TagChip key={r.name} name={r.name} count={r.things || undefined} />
                ))}
              </ChipRow>
            </Section>
          ) : null}
          <View style={{ marginTop: t.spacing.section }}>
            <Button label="All tags" icon="pricetags-outline" variant="plain" onPress={openTags} />
          </View>
        </>
      ) : err ? (
        <ErrorState
          error={err}
          onRetry={() => void tag.refetch()}
          title={gone ? 'This tag no longer exists.' : undefined}
          body={gone ? 'It may have been merged into another.' : undefined}
        />
      ) : (
        <View style={{ marginTop: t.spacing.section }}>
          <Skeleton variant="row" count={6} />
        </View>
      )}
    </Screen>
  );
}
