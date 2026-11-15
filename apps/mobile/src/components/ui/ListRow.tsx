import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme } from '@/src/theme';
import { Icon } from './Icon';
import { Text } from './Text';

export type ListRowProps = {
  title: ReactNode;
  subtitle?: ReactNode;
  left?: ReactNode;
  right?: ReactNode;
  onPress?: () => void;
  chevron?: boolean;
  /** Hairline under the row, inset 16 (default true). */
  separator?: boolean;
  titleLines?: number;
  subtitleLines?: number;
  /** Title colour, e.g. 'danger' for "Sign out". */
  titleTone?: 'default' | 'danger' | 'accent' | 'muted';
  accessibilityLabel?: string;
  accessibilityHint?: string;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

/** 44 pt minimum row with hairline separator. */
export function ListRow({
  title,
  subtitle,
  left,
  right,
  onPress,
  chevron,
  separator = true,
  titleLines = 2,
  subtitleLines = 2,
  titleTone = 'default',
  accessibilityLabel,
  accessibilityHint,
  disabled,
  style,
  testID,
}: ListRowProps) {
  const t = useTheme();
  const body = (
    <>
      {left ? <View style={styles.left}>{left}</View> : null}
      <View style={styles.middle}>
        {typeof title === 'string' ? (
          <Text variant="callout" tone={titleTone} numberOfLines={titleLines}>
            {title}
          </Text>
        ) : (
          title
        )}
        {subtitle ? (
          typeof subtitle === 'string' ? (
            <Text variant="subhead" tone="muted" numberOfLines={subtitleLines}>
              {subtitle}
            </Text>
          ) : (
            subtitle
          )
        ) : null}
      </View>
      {right ? <View style={styles.right}>{right}</View> : null}
      {chevron ? <Icon name="chevron-forward" size={18} color={t.colors.textFaint} /> : null}
    </>
  );
  const rowStyle = [
    styles.row,
    { paddingVertical: t.spacing.sm + 2 },
    separator ? { borderBottomWidth: t.sizes.hairline, borderBottomColor: t.colors.border } : null,
    style,
  ];
  if (!onPress) {
    return (
      <View style={rowStyle} testID={testID} accessible={!!accessibilityLabel} accessibilityLabel={accessibilityLabel}>
        {body}
      </View>
    );
  }
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      testID={testID}
      style={({ pressed }) => [
        rowStyle,
        pressed ? { backgroundColor: t.colors.surfaceAlt } : null,
      ]}
    >
      {body}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 44, gap: 12 },
  left: { alignItems: 'center', justifyContent: 'center' },
  middle: { flex: 1, gap: 2, minWidth: 0 },
  right: { alignItems: 'flex-end', justifyContent: 'center', gap: 4 },
});
