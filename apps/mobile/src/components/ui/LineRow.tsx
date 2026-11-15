import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import type { LinkOut, ThingRef } from '@/src/api/types';
import { formatDate, formatRange } from '@/src/lib/dates';
import { displayName } from '@/src/lib/text';
import { useTheme } from '@/src/theme';
import { TagChip, ThingChip } from './Chips';
import { Text } from './Text';

export type LineRowProps = {
  line: LinkOut;
  /** The page on screen: that end is written as plain text, not a link. */
  from?: string;
  /** Show the line's tags (default true). */
  showTags?: boolean;
  separator?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

/**
 * A line in sentence form: "Selin  ex-partner of  Mehmet", then dates, note and
 * "was dating" (the same line reworded, rule 13). Ended lines say "ended {date}".
 */
export function LineRow({ line, from, showTags = true, separator = true, style, testID }: LineRowProps) {
  const t = useTheme();
  const end = (ref: ThingRef) =>
    ref.id === from ? (
      <Text variant="callout" style={styles.self}>
        {displayName(ref)}
      </Text>
    ) : (
      <ThingChip thing={ref} />
    );
  const range = line.ended_at
    ? [line.started_at ? `since ${formatDate(line.started_at, { relative: false })}` : '', `ended ${formatDate(line.ended_at, { relative: false })}`]
        .filter(Boolean)
        .join(', ')
    : formatRange(line.started_at, null);
  const meta = [range, line.note].filter(Boolean).join(' · ');
  const label = `${displayName(line.source)} ${line.relation} ${displayName(line.target)}${line.was ? `, was ${line.was}` : ''}${range ? `, ${range}` : ''}`;
  return (
    <View
      testID={testID}
      accessibilityLabel={label}
      style={[
        styles.wrap,
        { paddingVertical: t.spacing.md },
        separator ? { borderBottomWidth: t.sizes.hairline, borderBottomColor: t.colors.border } : null,
        style,
      ]}
    >
      <View style={styles.sentence}>
        {end(line.source)}
        <Text variant="callout" tone={line.ended_at ? 'faint' : 'muted'}>
          {line.relation}
        </Text>
        {end(line.target)}
      </View>
      {meta ? (
        <Text variant="footnote" tone="muted">
          {meta}
        </Text>
      ) : null}
      {line.was ? (
        <Text variant="footnote" tone="faint" style={styles.was}>
          was {line.was}
        </Text>
      ) : null}
      {showTags && line.tags.length ? (
        <View style={styles.tags}>
          {line.tags.map((tag) => (
            <TagChip key={tag} name={tag} small />
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 6 },
  sentence: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  self: { fontWeight: '600' },
  was: { fontStyle: 'italic' },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 2 },
});
