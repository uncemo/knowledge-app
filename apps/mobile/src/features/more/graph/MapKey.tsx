import { useMemo, useState } from 'react';
import { Platform, Pressable, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { Icon, Text } from '@/src/components/ui';
import { haptics } from '@/src/lib';
import { useTheme } from '@/src/theme';
import type { MapGraph } from './mapTypes';

const MAIN = ['person', 'company', 'idea'];

type Props = {
  graph: MapGraph;
  /** Kinds chosen as a filter; empty: everything is shown. */
  selected: readonly string[];
  onChange: (kinds: string[]) => void;
  onLayout?: (e: LayoutChangeEvent) => void;
};

/**
 * The map's colour key, and its filter. Each kind with its colour (and, opened, how many are on
 * the map); tap kinds to show only those: the rest of the map fades, and only islands holding
 * them keep their names. The main kinds (the big bubbles) always show; the others when opened.
 */
export function MapKey({ graph, selected, onChange, onLayout }: Props) {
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
  const filtering = selected.length > 0;
  // Closed, a chosen small kind still shows, so what is filtered is never hidden.
  const shown = open ? [...main, ...rest] : [...main, ...rest.filter((k) => selected.includes(k))];
  const hiddenCount = rest.length - (shown.length - main.length);

  const toggle = (k: string) => {
    haptics.selection();
    onChange(selected.includes(k) ? selected.filter((x) => x !== k) : [...selected, k]);
  };

  const chip = (k: string) => {
    const info = t.kind(k);
    const on = selected.includes(k);
    const big = MAIN.includes(k);
    return (
      <Pressable
        key={k}
        onPress={() => toggle(k)}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: on }}
        accessibilityLabel={`${info.plural}, ${counts.get(k)} on the map`}
        accessibilityHint={on ? 'Stops showing only these' : 'Shows only these on the map'}
        hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
        style={({ pressed }) => [
          styles.chip,
          { borderRadius: t.radii.pill, opacity: pressed ? 0.6 : filtering && !on ? 0.45 : 1 },
          on ? { backgroundColor: info.tint } : null,
        ]}
      >
        <View style={[big ? styles.dotBig : styles.dot, { backgroundColor: info.color }]} />
        <Text variant="caption" tone={big || on ? 'default' : 'muted'} numberOfLines={1}>
          {info.plural}
          {open ? <Text variant="caption" tone="faint">{`  ${counts.get(k)}`}</Text> : null}
        </Text>
      </Pressable>
    );
  };

  return (
    <View
      onLayout={onLayout}
      style={[
        styles.card,
        { backgroundColor: t.colors.surface, borderColor: t.colors.border, borderRadius: t.radii.lg },
        Platform.OS === 'web' ? styles.webShadow : styles.shadow,
      ]}
    >
      <View style={open ? styles.column : styles.row}>
        {shown.map(chip)}
        <View style={styles.tools}>
          {rest.length ? (
            <Pressable
              onPress={() => setOpen((o) => !o)}
              accessibilityRole="button"
              accessibilityState={{ expanded: open }}
              accessibilityLabel={open ? 'Show fewer kinds' : 'Show every kind'}
              hitSlop={6}
              style={({ pressed }) => [styles.chip, { opacity: pressed ? 0.6 : 1 }]}
            >
              <Icon name={open ? 'chevron-down' : 'chevron-up'} size={14} color={t.colors.textMuted} />
              <Text variant="caption" tone="muted">
                {open ? 'Fewer' : hiddenCount > 0 ? `${hiddenCount} more` : 'All kinds'}
              </Text>
            </Pressable>
          ) : null}
          {filtering ? (
            <Pressable
              onPress={() => onChange([])}
              accessibilityRole="button"
              accessibilityLabel="Show everything again"
              hitSlop={6}
              style={({ pressed }) => [styles.chip, { opacity: pressed ? 0.6 : 1 }]}
            >
              <Icon name="close-circle" size={14} color={t.colors.accent} />
              <Text variant="caption" tone="accent">
                Show all
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { paddingHorizontal: 6, paddingVertical: 4, borderWidth: StyleSheet.hairlineWidth, minHeight: 36, justifyContent: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' },
  column: { gap: 2 },
  tools: { flexDirection: 'row', alignItems: 'center' },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8, paddingVertical: 6 },
  dotBig: { width: 10, height: 10, borderRadius: 5 },
  dot: { width: 7, height: 7, borderRadius: 3.5, marginHorizontal: 1.5 },
  shadow: { shadowColor: '#000', shadowOpacity: 0.1, shadowRadius: 12, shadowOffset: { width: 0, height: 3 }, elevation: 4 },
  webShadow: { boxShadow: '0 3px 14px rgba(0,0,0,0.1)' },
});
