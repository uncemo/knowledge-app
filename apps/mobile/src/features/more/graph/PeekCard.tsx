import { Platform, Pressable, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import Animated, { FadeIn, FadeInDown, FadeOut, FadeOutDown } from 'react-native-reanimated';
import { Button, IconButton, KindIcon, Text } from '@/src/components/ui';
import { useTheme } from '@/src/theme';
import { fullName, kindLine } from './focus';
import type { MapNode } from './layout';

export type PeekCardProps = {
  node: MapNode;
  /** "4 people · 2 ideas". */
  counts: string;
  onSeeAll: () => void;
  onOpen: () => void;
  /** Re-centre the map on this page; left out when the map is already around it. */
  onCentre?: () => void;
  onClose: () => void;
  onLayout?: (e: LayoutChangeEvent) => void;
  reduceMotion?: boolean;
};

/**
 * The compact card at the bottom of the map for the focused bubble: what it is, what it is joined
 * to, and two ways in. It stays mounted while focus moves between bubbles, so only its text changes.
 */
export function PeekCard({ node, counts, onSeeAll, onOpen, onCentre, onClose, onLayout, reduceMotion }: PeekCardProps) {
  const t = useTheme();
  const k = t.kind(node.is_agent ? 'agent' : node.type);
  const name = fullName(node);
  const color = node.is_self ? t.colors.accent : k.color;
  return (
    <Animated.View
      entering={reduceMotion ? FadeIn.duration(150) : FadeInDown.duration(220)}
      exiting={reduceMotion ? FadeOut.duration(120) : FadeOutDown.duration(160)}
      onLayout={onLayout}
      style={[
        styles.card,
        {
          backgroundColor: t.colors.surface,
          borderColor: t.colors.border,
          borderRadius: t.radii.lg,
          padding: t.spacing.md,
          gap: t.spacing.md,
        },
        Platform.OS === 'web' ? styles.webShadow : styles.shadow,
      ]}
    >
      <View style={[styles.row, { gap: t.spacing.md }]}>
        {/* The whole top row opens the full card too: a bigger target for the main action. */}
        <Pressable
          onPress={onSeeAll}
          style={[styles.row, styles.grow, { gap: t.spacing.md }]}
          accessibilityRole="button"
          accessibilityLabel={`${name}, ${kindLine(node, k.label)}. ${counts}.`}
          accessibilityHint="Shows everything about it"
        >
          <KindIcon type={node.is_agent ? 'agent' : node.type} size={22} tinted circle={46} />
          <View style={styles.grow}>
            <Text variant="headline" numberOfLines={2}>
              {name}
            </Text>
            <Text variant="subhead" color={color} numberOfLines={1}>
              {kindLine(node, k.label)}
            </Text>
            <Text variant="footnote" tone="faint" numberOfLines={1} style={styles.counts}>
              {counts}
            </Text>
          </View>
        </Pressable>
        <View style={[styles.row, styles.corner]}>
          <IconButton icon="open-outline" tone="muted" accessibilityLabel="Open page" onPress={onOpen} />
          <IconButton icon="close" tone="muted" accessibilityLabel="Close, show the whole map" onPress={onClose} />
        </View>
      </View>
      <View style={[styles.row, { gap: t.spacing.sm }]}>
        {onCentre ? (
          <Button
            label="Centre here"
            icon="locate-outline"
            size="sm"
            onPress={onCentre}
            accessibilityHint="Shows the map around this page"
            style={styles.grow}
          />
        ) : null}
        <Button
          label="See everything"
          icon="albums-outline"
          size="sm"
          variant={onCentre ? 'secondary' : 'primary'}
          onPress={onSeeAll}
          style={styles.grow}
        />
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: StyleSheet.hairlineWidth, width: '100%', maxWidth: 520 },
  shadow: { shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 16, shadowOffset: { width: 0, height: 4 }, elevation: 6 },
  webShadow: { boxShadow: '0 4px 20px rgba(0,0,0,0.12)' },
  row: { flexDirection: 'row', alignItems: 'center' },
  grow: { flex: 1 },
  counts: { marginTop: 2 },
  corner: { alignSelf: 'flex-start', marginTop: -6, marginRight: -6 },
});
