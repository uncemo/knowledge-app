import { StyleSheet, View } from 'react-native';
import type { LinkOut } from '@/src/api/types';
import { TagChip, Text } from '@/src/components/ui';
import { formatRange } from '@/src/lib/dates';
import { useTheme } from '@/src/theme';
import { lineTags } from './logic';

/**
 * Under the other end of a line: its dates, its note and "was {was}" (the same line reworded,
 * rule 13). Renders nothing when there is nothing to say.
 */
export function LineMeta({ line }: { line: LinkOut }) {
  const range = formatRange(line.started_at, line.ended_at);
  const meta = [range, line.note].filter(Boolean).join(' · ');
  if (!meta && !line.was) return null;
  return (
    <View style={styles.wrap}>
      {meta ? (
        <Text variant="subhead" tone="muted">
          {meta}
        </Text>
      ) : null}
      {line.was ? (
        <Text variant="footnote" tone="faint" style={styles.was}>
          was {line.was}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * The line's own tags, under its row (not inside it: a tappable chip may not sit inside a
 * tappable row). Draws the row's separator itself.
 */
export function LineTags({ line }: { line: LinkOut }) {
  const t = useTheme();
  const tags = lineTags(line);
  return (
    <View
      style={[
        styles.tags,
        { borderBottomWidth: t.sizes.hairline, borderBottomColor: t.colors.border },
        tags.length ? styles.tagsFilled : null,
      ]}
    >
      {tags.map((tag) => (
        <TagChip key={tag} name={tag} small />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 4 },
  was: { fontStyle: 'italic' },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingLeft: 48 },
  tagsFilled: { paddingBottom: 10, marginTop: -4 },
});
