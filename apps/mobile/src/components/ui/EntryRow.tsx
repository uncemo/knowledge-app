import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import type { EntryDetail, EntryOut } from '@/src/api/types';
import { formatTime } from '@/src/lib/dates';
import { entryKindOf, STATUS_LABELS, withoutDays } from '@/src/lib/kinds';
import { openEntry } from '@/src/lib/nav';
import { hostOf } from '@/src/lib/text';
import { useTheme } from '@/src/theme';
import { AuthImage } from './AuthImage';
import { ThingChip } from './Chips';
import { Icon } from './Icon';
import { StatusPill } from './StatusPill';
import { Text } from './Text';

export type EntryRowProps = {
  entry: EntryOut | EntryDetail;
  /** Smaller: 2 lines of text, no separator (for turns and "Sources"). */
  compact?: boolean;
  /** Default: open the note. */
  onPress?: () => void;
  separator?: boolean;
  /** Max page chips (default 4). */
  maxChips?: number;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

/** What a note says in one line, when it has no text yet. */
export function entryPreview(entry: EntryOut): string {
  const text = entry.raw_text?.trim();
  if (text) return text;
  if (entry.kind === 'link') return hostOf(entry.source_url) || 'Link';
  return entryKindOf(entry.kind).empty;
}

/** A note in a list: icon or thumbnail, text, the pages it touched, date and status. */
export function EntryRow({ entry, compact, onPress, separator = !compact, maxChips = 4, style, testID }: EntryRowProps) {
  const t = useTheme();
  const k = entryKindOf(entry.kind);
  const preview = entryPreview(entry);
  const things = 'things' in entry ? withoutDays(entry.things) : [];
  const shown = things.slice(0, maxChips);
  const more = things.length - shown.length;
  const isPhoto = entry.kind === 'photo' && entry.has_file;
  const date = formatTime(entry.created_at);
  const lead = isPhoto ? 44 : 32;
  // Only the icon, text, date and status open the note. The page chips sit below as siblings,
  // so each chip is its own button (never a button inside a button).
  return (
    <View
      accessible={false}
      testID={testID}
      style={[
        { paddingVertical: compact ? t.spacing.sm : t.spacing.md, gap: 8 },
        separator ? { borderBottomWidth: t.sizes.hairline, borderBottomColor: t.colors.border } : null,
        style,
      ]}
    >
      <Pressable
        onPress={onPress ?? (() => openEntry(entry.id))}
        accessibilityRole="button"
        accessibilityLabel={`${k.label}: ${preview.slice(0, 120)}. ${date}. ${STATUS_LABELS[entry.status] ?? entry.status}.`}
        accessibilityHint="Opens the note"
        style={({ pressed }) => [styles.row, pressed ? { opacity: 0.6 } : null]}
      >
        {isPhoto ? (
          <AuthImage entryId={entry.id} style={{ width: 44, height: 44, borderRadius: t.radii.sm }} />
        ) : (
          <View style={[styles.icon, { backgroundColor: t.colors.surfaceAlt }]}>
            <Icon name={k.icon} size={16} color={t.colors.textMuted} />
          </View>
        )}
        <View style={styles.middle}>
          <Text variant={compact ? 'subhead' : 'callout'} numberOfLines={compact ? 2 : 3}>
            {preview}
          </Text>
        </View>
        <View style={styles.right}>
          <Text variant="footnote" tone="faint" numberOfLines={1}>
            {date}
          </Text>
          <StatusPill status={entry.status} />
        </View>
      </Pressable>
      {shown.length ? (
        <View style={[styles.chips, { paddingLeft: lead + 12 }]}>
          {shown.map((th) => (
            <ThingChip key={th.id} thing={th} showNew />
          ))}
          {more > 0 ? (
            <Text variant="footnote" tone="muted" style={styles.more}>
              +{more}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, minHeight: 44 },
  icon: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', marginTop: 2 },
  middle: { flex: 1, minWidth: 0 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' },
  more: { paddingHorizontal: 2 },
  right: { alignItems: 'flex-end', gap: 6, maxWidth: 110 },
});
