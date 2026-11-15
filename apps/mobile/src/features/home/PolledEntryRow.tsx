import { StyleSheet, View } from 'react-native';
import { useEntry } from '@/src/api/hooks';
import { EntryRow, Skeleton, Text } from '@/src/components/ui';
import { toAppError } from '@/src/lib/errors';

/**
 * A note that is being filed, re-read until it is done or failed (polling rules live in
 * useEntry: 2 s, then 10 s, stops when unfocused or after 5 minutes). Compact EntryRow:
 * once filed it shows the pages it touched.
 */
export function PolledEntryRow({ entryId }: { entryId: string }) {
  const { data, error, isPending } = useEntry(entryId, { poll: true });
  if (data) return <EntryRow entry={data} compact />;
  if (isPending) return <Skeleton variant="row" style={styles.skeleton} />;
  const e = toAppError(error);
  return (
    <View style={styles.missing}>
      <Text variant="footnote" tone="muted">
        {e.kind === 'notFound' ? 'This note no longer exists.' : "Couldn't load this note just now."}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  skeleton: { marginVertical: -4 },
  missing: { paddingVertical: 8 },
});
