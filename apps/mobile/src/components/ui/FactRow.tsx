import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import type { FactOut } from '@/src/api/types';
import { formatRange } from '@/src/lib/dates';
import { openEntry, openUrl } from '@/src/lib/nav';
import { hostOf } from '@/src/lib/text';
import { useTheme } from '@/src/theme';
import { ThingChip } from './Chips';
import { Icon } from './Icon';
import { Text } from './Text';

export type FactRowProps = {
  fact: FactOut;
  /** Put the page it is on (as a chip) before the text. */
  showThing?: boolean;
  /** Default: open the note it came from (when known). */
  onPress?: () => void;
  separator?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

/**
 * A note on a page. Web notes always say "From the web · host" (rule 14). Past notes are muted.
 */
export function FactRow({ fact, showThing, onPress, separator = true, style, testID }: FactRowProps) {
  const t = useTheme();
  const past = !!fact.ended_at;
  const range = formatRange(fact.started_at, fact.ended_at);
  const web = fact.origin === 'web';
  const press = onPress ?? (fact.entry_id ? () => openEntry(fact.entry_id!) : undefined);
  const body = (
    <>
      <Text variant="body" tone={past ? 'muted' : 'default'}>
        {fact.text}
      </Text>
      {range ? (
        <Text variant="footnote" tone="faint">
          {range}
        </Text>
      ) : null}
    </>
  );
  // Only the text and dates open the note. The page chip and the web link are siblings of that
  // area, so each is its own button (never a button inside a button).
  return (
    <View
      accessible={false}
      testID={testID}
      style={[
        styles.wrap,
        { paddingVertical: t.spacing.md },
        separator ? { borderBottomWidth: t.sizes.hairline, borderBottomColor: t.colors.border } : null,
        style,
      ]}
    >
      {showThing ? <ThingChip thing={fact.thing} /> : null}
      {press ? (
        <Pressable
          onPress={press}
          accessibilityRole="button"
          accessibilityHint="Opens the note it came from"
          style={({ pressed }) => [styles.wrap, pressed ? { opacity: 0.6 } : null]}
        >
          {body}
        </Pressable>
      ) : (
        <View style={styles.wrap}>{body}</View>
      )}
      {web ? (
        <Pressable
          onPress={fact.source_url ? () => openUrl(fact.source_url!) : undefined}
          disabled={!fact.source_url}
          hitSlop={8}
          accessibilityRole="link"
          accessibilityLabel={`From the web, ${hostOf(fact.source_url) || 'a saved link'}. Opens the page.`}
          style={styles.web}
        >
          <Icon name="globe-outline" size={14} color={t.colors.textMuted} />
          <Text variant="footnote" tone="muted">
            From the web{fact.source_url ? ` · ${hostOf(fact.source_url)}` : ''}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 6 },
  web: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 28, alignSelf: 'flex-start' },
});
