import { useState, type ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';
import { useTheme } from '@/src/theme';
import { Text } from './Text';

const MAX_LINES = 6;

/**
 * What the owner sent, on the right in an accentSoft bubble. Home and Ask both use it: 6 lines,
 * then "Show more". `footer` sits under the text (Ask: "Web search on").
 */
export function OwnerBubble({ text, footer, accessibilityLabel }: { text: string; footer?: ReactNode; accessibilityLabel?: string }) {
  const t = useTheme();
  const [expanded, setExpanded] = useState(false);
  const [clamped, setClamped] = useState(false);
  // Native measures the lines; the web build has no onTextLayout, so it estimates.
  const long = Platform.OS === 'web' ? text.length > 360 || text.split('\n').length > MAX_LINES : clamped;
  return (
    <View style={[styles.bubble, { backgroundColor: t.colors.accentSoft, borderRadius: t.radii.md }]} accessibilityLabel={accessibilityLabel}>
      <Text
        variant="body"
        selectable
        numberOfLines={expanded ? undefined : MAX_LINES}
        onTextLayout={(e) => {
          if (!expanded && e.nativeEvent.lines.length >= MAX_LINES) setClamped(true);
        }}
      >
        {text}
      </Text>
      {long && !expanded ? (
        <Pressable onPress={() => setExpanded(true)} accessibilityRole="button" accessibilityLabel="Show more" hitSlop={10} style={styles.more}>
          <Text variant="footnote" tone="accent" style={styles.bold}>
            Show more
          </Text>
        </Pressable>
      ) : null}
      {footer}
    </View>
  );
}

const styles = StyleSheet.create({
  bubble: { alignSelf: 'flex-end', maxWidth: '85%', paddingHorizontal: 12, paddingVertical: 8, gap: 4 },
  more: { alignSelf: 'flex-start' },
  bold: { fontWeight: '600' },
});
