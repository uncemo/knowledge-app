import { Fragment, useMemo } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import type { AskSource } from '@/src/api/types';
import { openEntry } from '@/src/lib/nav';
import { parseCitations, type CitedSegment } from '@/src/lib/text';
import { useTheme } from '@/src/theme';
import { Icon } from './Icon';
import { Text } from './Text';

export type CitedTextProps = {
  text: string;
  sources: AskSource[];
  /** Render the "From the web:" part as its own block (default true). */
  splitWeb?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

/**
 * An answer with [E3] markers turned into numbered source chips (1, 2, ... by first appearance;
 * use `parseCitations(text, sources).numbered` for the matching "From your notes" list).
 * Other bracket handles are removed. "From the web:" and after is a separate block.
 */
export function CitedText({ text, sources, splitWeb = true, style, testID }: CitedTextProps) {
  const t = useTheme();
  const parsed = useMemo(() => parseCitations(text, sources), [text, sources]);
  const main = splitWeb || !parsed.web ? parsed.main : [...parsed.main, { kind: 'text' as const, text: '\n\nFrom the web: ' }, ...parsed.web];
  return (
    <View style={[styles.wrap, style]} testID={testID}>
      {main.length ? <CitedSegments segments={main} /> : null}
      {splitWeb && parsed.web && parsed.web.length ? (
        <View style={[styles.web, { backgroundColor: t.colors.surfaceAlt, borderRadius: t.radii.md, padding: t.spacing.md }]}>
          <View style={styles.webTitle}>
            <Icon name="globe-outline" size={16} color={t.colors.textMuted} />
            <Text variant="footnote" tone="muted" style={styles.bold}>
              From the web
            </Text>
          </View>
          <CitedSegments segments={parsed.web} />
        </View>
      ) : null}
    </View>
  );
}

/** Text with numbered source links, for screens that lay out the web part themselves (Ask). */
export function CitedSegments({ segments }: { segments: CitedSegment[] }) {
  const t = useTheme();
  return (
    <Text variant="body" selectable>
      {segments.map((s, i) =>
        s.kind === 'text' ? (
          <Fragment key={i}>{s.text}</Fragment>
        ) : (
          <Text
            key={i}
            variant="caption"
            tone="accent"
            onPress={() => openEntry(s.entryId)}
            accessibilityRole="link"
            accessibilityLabel={`Source ${s.number}, open the note`}
            suppressHighlighting={false}
            style={{ backgroundColor: t.colors.accentSoft }}
          >
            {` ${s.number} `}
          </Text>
        ),
      )}
    </Text>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 12 },
  web: { gap: 6 },
  webTitle: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  bold: { fontWeight: '600' },
});
