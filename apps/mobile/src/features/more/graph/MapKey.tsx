import { useMemo, useState } from 'react';
import { Platform, Pressable, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { Icon, Text } from '@/src/components/ui';
import { useTheme } from '@/src/theme';
import type { MapGraph } from './mapTypes';

const MAIN = ['person', 'company', 'idea'];

/**
 * The map's colour key: the main kinds (the big bubbles) always, every other kind on the map
 * (the small dots) when opened. Each kind with its colour, name and how many are on the map.
 */
export function MapKey({ graph, onLayout }: { graph: MapGraph; onLayout?: (e: LayoutChangeEvent) => void }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const counts = useMemo(() => {
    const c = new Map<string, number>();
    for (const n of graph.nodes) if (!n.is_self) c.set(n.kind, (c.get(n.kind) ?? 0) + 1);
    return c;
  }, [graph]);
  const main = MAIN.filter((k) => counts.get(k));
  const rest = [...counts.keys()].filter((k) => !MAIN.includes(k)).sort((a, b) => counts.get(b)! - counts.get(a)!);
  if (!main.length && !rest.length) return null;

  const row = (k: string, big: boolean) => {
    const info = t.kind(k);
    return (
      <View key={k} style={styles.item}>
        <View style={[big ? styles.dotBig : styles.dot, { backgroundColor: info.color }]} />
        <Text variant="caption" tone={big ? 'default' : 'muted'} numberOfLines={1}>
          {info.plural}
          {open ? <Text variant="caption" tone="faint">{`  ${counts.get(k)}`}</Text> : null}
        </Text>
      </View>
    );
  };

  return (
    <Pressable
      onPress={() => setOpen((o) => !o)}
      onLayout={onLayout}
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      accessibilityLabel={open ? 'Colour key, all kinds. Tap to show fewer.' : 'Colour key. Tap to show every kind.'}
      style={({ pressed }) => [
        styles.card,
        {
          backgroundColor: t.colors.surface,
          borderColor: t.colors.border,
          borderRadius: t.radii.lg,
          opacity: pressed ? 0.7 : 1,
        },
        Platform.OS === 'web' ? styles.webShadow : styles.shadow,
      ]}
    >
      <View style={open ? styles.column : styles.row}>
        {main.map((k) => row(k, true))}
        {open ? rest.map((k) => row(k, false)) : null}
        {rest.length ? (
          <View style={styles.item}>
            <Icon name={open ? 'chevron-down' : 'chevron-up'} size={14} color={t.colors.textMuted} />
            <Text variant="caption" tone="muted">
              {open ? 'Fewer' : `${rest.length} more`}
            </Text>
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { paddingHorizontal: 12, paddingVertical: 8, borderWidth: StyleSheet.hairlineWidth, minHeight: 36, justifyContent: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  column: { gap: 6 },
  item: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dotBig: { width: 10, height: 10, borderRadius: 5 },
  dot: { width: 7, height: 7, borderRadius: 3.5, marginHorizontal: 1.5 },
  shadow: { shadowColor: '#000', shadowOpacity: 0.1, shadowRadius: 12, shadowOffset: { width: 0, height: 3 }, elevation: 4 },
  webShadow: { boxShadow: '0 3px 14px rgba(0,0,0,0.1)' },
});
