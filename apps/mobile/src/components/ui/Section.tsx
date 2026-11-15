import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme } from '@/src/theme';
import { Icon } from './Icon';
import { Text } from './Text';

export type SectionProps<T = unknown> = {
  title: string;
  /** Shown after the title ("Talks 4"). Defaults to items.length when items are given. */
  count?: number;
  /** Children, or use items + renderItem to get "Show all {n}". */
  children?: ReactNode;
  /** When given and empty, the section renders nothing (empty sections are hidden). */
  items?: readonly T[];
  renderItem?: (item: T, index: number) => ReactNode;
  /** Show this many items, then "Show all {n}" (expands in place). */
  limit?: number;
  collapsible?: boolean;
  defaultCollapsed?: boolean;
  /** Right side of the title row. */
  right?: ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

/** A titled block. 24 pt above. Hidden when `items` is empty. */
export function Section<T>({
  title,
  count,
  children,
  items,
  renderItem,
  limit,
  collapsible,
  defaultCollapsed,
  right,
  style,
  testID,
}: SectionProps<T>) {
  const t = useTheme();
  const [collapsed, setCollapsed] = useState(!!defaultCollapsed);
  const [expanded, setExpanded] = useState(false);
  if (items && items.length === 0) return null;
  const n = count ?? items?.length;
  const visible = items && renderItem ? (limit && !expanded ? items.slice(0, limit) : items) : null;
  const hidden = items && limit && !expanded ? Math.max(0, items.length - limit) : 0;

  const titleNode = (
    <View style={styles.titleText}>
      <Text variant="headline" accessibilityRole="header">
        {title}
        {n != null ? (
          <Text variant="headline" tone="faint" style={styles.count}>
            {'  '}
            {n}
          </Text>
        ) : null}
      </Text>
    </View>
  );

  return (
    <View style={[{ marginTop: t.spacing.section }, style]} testID={testID}>
      <View style={[styles.titleRow, { marginBottom: collapsed ? 0 : t.spacing.sm }]}>
        {collapsible ? (
          <Pressable
            onPress={() => setCollapsed((c) => !c)}
            accessibilityRole="button"
            accessibilityLabel={`${title}${n != null ? ` ${n}` : ''}`}
            accessibilityState={{ expanded: !collapsed }}
            style={styles.toggle}
          >
            {titleNode}
            <Icon name={collapsed ? 'chevron-down' : 'chevron-up'} size={18} color={t.colors.textMuted} />
          </Pressable>
        ) : (
          titleNode
        )}
        {right}
      </View>
      {collapsed ? null : (
        <>
          {visible ? visible.map((item, i) => renderItem!(item, i)) : children}
          {hidden > 0 ? (
            <Pressable
              onPress={() => setExpanded(true)}
              accessibilityRole="button"
              accessibilityLabel={`Show all ${items!.length}`}
              style={styles.more}
            >
              <Text variant="callout" tone="accent">
                Show all {items!.length}
              </Text>
            </Pressable>
          ) : null}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 28 },
  titleText: { flexShrink: 1 },
  count: { fontWeight: '400' },
  toggle: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, flex: 1 },
  more: { minHeight: 44, justifyContent: 'center' },
});
