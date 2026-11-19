import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import type { ThingRef } from '@/src/api/types';
import { isDay } from '@/src/lib/kinds';
import { openEntry, openTag, openThing } from '@/src/lib/nav';
import { displayName, splitTag } from '@/src/lib/text';
import { useTheme } from '@/src/theme';
import { Icon } from './Icon';
import { Text } from './Text';

/** Chips are 32 high; hitSlop brings the target to 44. */
const SLOP = { top: 6, bottom: 6, left: 2, right: 2 };

export type ThingChipProps = {
  thing: Pick<ThingRef, 'id' | 'name' | 'type'> & { created?: boolean; is_self?: boolean };
  /** Mark pages this note created with a small "new" dot. */
  showNew?: boolean;
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

/** Kind icon + name in the kind tint. A day renders as plain, non-tappable date text. */
export function ThingChip({ thing, showNew, onPress, style, testID }: ThingChipProps) {
  const t = useTheme();
  const name = displayName(thing);
  if (isDay(thing.type)) {
    return (
      <View style={[styles.chip, { height: t.sizes.chip }, style]} testID={testID}>
        <Text variant="footnote" tone="muted">
          {name}
        </Text>
      </View>
    );
  }
  const k = t.kind(thing.type);
  const isNew = showNew && thing.created;
  return (
    <Pressable
      onPress={onPress ?? (() => openThing(thing))}
      hitSlop={SLOP}
      accessibilityRole="link"
      accessibilityLabel={`${name}, ${k.label}${thing.is_self ? ', you' : ''}${isNew ? ', new page' : ''}`}
      testID={testID}
      style={({ pressed }) => [
        styles.chip,
        { height: t.sizes.chip, backgroundColor: k.tint, borderRadius: t.radii.sm, paddingHorizontal: 10, opacity: pressed ? 0.6 : 1 },
        style,
      ]}
    >
      <Icon name={k.icon} size={14} color={k.color} />
      <Text variant="footnote" color={t.colors.text} numberOfLines={1} style={styles.chipText}>
        {name}
      </Text>
      {thing.is_self ? (
        <Text variant="caption" tone="accent" style={styles.you} accessibilityElementsHidden>
          You
        </Text>
      ) : null}
      {isNew ? <View style={[styles.newDot, { backgroundColor: t.colors.accent }]} accessibilityElementsHidden /> : null}
    </Pressable>
  );
}

export type TagChipProps = {
  name: string;
  count?: number;
  /** Default: open the tag page. */
  onPress?: () => void;
  /** Shows an x (Map filters). */
  onRemove?: () => void;
  selected?: boolean;
  small?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

/** "#name" on surfaceAlt. With "/" the parent part is faint. */
export function TagChip({ name, count, onPress, onRemove, selected, small, style, testID }: TagChipProps) {
  const t = useTheme();
  const { parent, leaf } = splitTag(name);
  const press = onRemove ?? onPress ?? (() => openTag(name));
  return (
    <Pressable
      onPress={press}
      hitSlop={small ? { top: 10, bottom: 10, left: 2, right: 2 } : SLOP}
      accessibilityRole={onRemove || onPress ? 'button' : 'link'}
      accessibilityLabel={onRemove ? `Remove tag ${name}` : `Tag ${name}${count != null ? `, ${count}` : ''}`}
      testID={testID}
      style={({ pressed }) => [
        styles.chip,
        {
          height: small ? 24 : t.sizes.chip,
          backgroundColor: selected ? t.colors.accentSoft : t.colors.surfaceAlt,
          borderRadius: t.radii.sm,
          paddingHorizontal: small ? 8 : 10,
          opacity: pressed ? 0.6 : 1,
        },
        style,
      ]}
    >
      <Text variant={small ? 'caption' : 'footnote'} tone={selected ? 'accent' : 'muted'} numberOfLines={1} style={small ? styles.smallText : undefined}>
        #{parent ? <Text variant={small ? 'caption' : 'footnote'} tone="faint" style={small ? styles.smallText : undefined}>{parent}</Text> : null}
        {leaf}
        {count != null ? <Text variant={small ? 'caption' : 'footnote'} tone="faint"> {count}</Text> : null}
      </Text>
      {onRemove ? <Icon name="close" size={14} color={t.colors.textMuted} /> : null}
    </Pressable>
  );
}

/** A small numbered circle that opens the cited note. */
export function SourceChip({ index, entryId, style, testID }: { index: number; entryId: string; style?: StyleProp<ViewStyle>; testID?: string }) {
  const t = useTheme();
  return (
    <Pressable
      onPress={() => openEntry(entryId)}
      hitSlop={10}
      accessibilityRole="link"
      accessibilityLabel={`Source ${index}, open the note`}
      testID={testID}
      style={({ pressed }) => [
        styles.source,
        { backgroundColor: t.colors.accentSoft, borderRadius: t.radii.pill, opacity: pressed ? 0.6 : 1 },
        style,
      ]}
    >
      <Text variant="caption" tone="accent">
        {index}
      </Text>
    </Pressable>
  );
}

/** A wrapping row of chips with the standard gap. */
export function ChipRow({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.row, style]}>{children}</View>;
}

const styles = StyleSheet.create({
  you: { fontWeight: '600' },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 5, alignSelf: 'flex-start', maxWidth: '100%' },
  chipText: { flexShrink: 1 },
  smallText: { fontWeight: '400' },
  newDot: { width: 6, height: 6, borderRadius: 3 },
  source: { minWidth: 24, height: 24, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center' },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
});
