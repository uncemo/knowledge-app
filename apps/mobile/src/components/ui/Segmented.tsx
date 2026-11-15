import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { haptics } from '@/src/lib/haptics';
import { useTheme } from '@/src/theme';
import { Text } from './Text';

export type SegmentedProps<V extends string> = {
  options: { value: V; label: string; badge?: number }[];
  value: V;
  onChange: (value: V) => void;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

export function Segmented<V extends string>({ options, value, onChange, style, testID }: SegmentedProps<V>) {
  const t = useTheme();
  return (
    <View
      accessibilityRole="tablist"
      testID={testID}
      style={[styles.wrap, { backgroundColor: t.colors.surfaceAlt, borderRadius: t.radii.md }, style]}
    >
      {options.map((o) => {
        const active = o.value === value;
        return (
          <Pressable
            key={o.value}
            onPress={() => {
              if (active) return;
              haptics.selection();
              onChange(o.value);
            }}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            accessibilityLabel={o.badge ? `${o.label}, ${o.badge}` : o.label}
            style={[
              styles.seg,
              { borderRadius: t.radii.md - 3 },
              active ? { backgroundColor: t.colors.surface, shadowColor: '#000', shadowOpacity: 0.08, shadowRadius: 3, shadowOffset: { width: 0, height: 1 } } : null,
            ]}
          >
            <Text variant="subhead" tone={active ? 'default' : 'muted'} style={active ? styles.bold : undefined}>
              {o.label}
            </Text>
            {o.badge ? (
              <View style={[styles.badge, { backgroundColor: t.colors.accent }]}>
                <Text variant="caption" tone="onAccent">
                  {o.badge > 99 ? '99+' : o.badge}
                </Text>
              </View>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flexDirection: 'row', padding: 3 },
  seg: { flex: 1, minHeight: 38, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6 },
  bold: { fontWeight: '600' },
  badge: { minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 5, alignItems: 'center', justifyContent: 'center' },
});
