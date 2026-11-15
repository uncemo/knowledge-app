import { useEffect, useRef, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';
import { haptics } from '@/src/lib/haptics';
import { useTheme } from '@/src/theme';
import { Text } from './Text';

export type FilterChipsProps = {
  options: { value: string; label: string }[];
  /** A string for single select, an array for multi. */
  value: string | string[];
  multi?: boolean;
  onChange: (value: string | string[]) => void;
  /** Extra chips after the options (Map: tag chips, "+ Tag", "Clear"). */
  trailing?: ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

/** One horizontally scrolling row of filter chips. Bleeds to the screen edges. */
export function FilterChips({ options, value, multi, onChange, trailing, style, testID }: FilterChipsProps) {
  const t = useTheme();
  const selected = new Set(Array.isArray(value) ? value : [value]);
  const firstSelected = options.find((o) => selected.has(o.value))?.value ?? null;

  // Keep the chosen chip in view, so it is always clear which filter is on.
  const scrollRef = useRef<ScrollView>(null);
  const boxes = useRef(new Map<string, { x: number; w: number }>());
  const offset = useRef(0);
  const viewWidth = useRef(0);
  const scrolledFor = useRef<string | null>(null);
  /** Scroll only as far as needed to show the whole chip (no jump when it is already visible). */
  const reveal = (v: string | null, animated: boolean) => {
    if (v === null) return;
    const box = boxes.current.get(v);
    if (!box || !viewWidth.current) return;
    scrolledFor.current = v;
    const pad = t.spacing.gutter;
    const left = offset.current;
    const right = left + viewWidth.current;
    let to: number | null = null;
    if (box.x - pad < left) to = box.x - pad;
    else if (box.x + box.w + pad > right) to = box.x + box.w + pad - viewWidth.current;
    if (to !== null) scrollRef.current?.scrollTo({ x: Math.max(0, to), animated });
  };
  useEffect(() => {
    reveal(firstSelected, true);
    // reveal reads refs only; running again on its identity would change nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstSelected]);
  const onChipLayout = (v: string) => (e: LayoutChangeEvent) => {
    boxes.current.set(v, { x: e.nativeEvent.layout.x, w: e.nativeEvent.layout.width });
    // First layout (or the chips re-laid out): show the chosen one without animating.
    if (v === firstSelected && scrolledFor.current !== v) reveal(v, false);
  };
  const toggle = (v: string) => {
    haptics.selection();
    if (!multi) {
      onChange(v);
      return;
    }
    const next = new Set(selected);
    if (next.has(v)) next.delete(v);
    else next.add(v);
    onChange(options.map((o) => o.value).filter((o) => next.has(o)));
  };
  return (
    <ScrollView
      ref={scrollRef}
      onLayout={(e) => {
        viewWidth.current = e.nativeEvent.layout.width;
        if (scrolledFor.current !== firstSelected) reveal(firstSelected, false);
      }}
      onScroll={(e) => {
        offset.current = e.nativeEvent.contentOffset.x;
      }}
      scrollEventThrottle={32}
      horizontal
      showsHorizontalScrollIndicator={false}
      style={[{ marginHorizontal: -t.spacing.gutter, flexGrow: 0 }, style]}
      contentContainerStyle={[styles.row, { paddingHorizontal: t.spacing.gutter }]}
      keyboardShouldPersistTaps="handled"
      testID={testID}
    >
      {options.map((o) => {
        const active = selected.has(o.value);
        return (
          <FilterChip
            key={o.value}
            label={o.label}
            active={active}
            onPress={() => toggle(o.value)}
            multi={multi}
            onLayout={onChipLayout(o.value)}
          />
        );
      })}
      {trailing}
    </ScrollView>
  );
}

/** One chip in the filter style (also for "+ Tag" / "Clear"). */
export function FilterChip({
  label,
  active,
  onPress,
  multi,
  onLayout,
}: {
  label: string;
  active?: boolean;
  onPress: () => void;
  multi?: boolean;
  onLayout?: (e: LayoutChangeEvent) => void;
}) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      onLayout={onLayout}
      hitSlop={{ top: 6, bottom: 6 }}
      accessibilityRole={multi ? 'checkbox' : 'radio'}
      accessibilityState={multi ? { checked: !!active } : { selected: !!active }}
      accessibilityLabel={label}
      style={({ pressed }) => [
        styles.chip,
        {
          height: t.sizes.chip,
          borderRadius: t.radii.pill,
          backgroundColor: active ? t.colors.accentSoft : t.colors.surface,
          borderColor: active ? t.colors.accent : t.colors.border,
          opacity: pressed ? 0.6 : 1,
        },
      ]}
    >
      <Text variant="subhead" tone={active ? 'accent' : 'default'} style={active ? styles.bold : undefined} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { gap: 8, alignItems: 'center', paddingVertical: 6 },
  chip: { paddingHorizontal: 14, alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth },
  bold: { fontWeight: '600' },
});
