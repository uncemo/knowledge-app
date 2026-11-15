import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme, type IconName } from '@/src/theme';
import { Icon } from './Icon';

export type IconButtonProps = {
  icon: IconName;
  onPress: () => void;
  accessibilityLabel: string;
  tone?: 'default' | 'muted' | 'accent' | 'danger' | 'onDark';
  /** A small dot (e.g. filters are on). */
  badge?: boolean;
  disabled?: boolean;
  size?: number;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

/** 44 x 44 icon-only button. Always has an accessibility label. */
export function IconButton({ icon, onPress, accessibilityLabel, tone = 'default', badge, disabled, size = 22, style, testID }: IconButtonProps) {
  const t = useTheme();
  const color = {
    default: t.colors.text,
    muted: t.colors.textMuted,
    accent: t.colors.accent,
    danger: t.colors.danger,
    onDark: '#FFFFFF',
  }[tone];
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: !!disabled }}
      testID={testID}
      style={({ pressed }) => [styles.base, { opacity: disabled ? 0.35 : pressed ? 0.5 : 1 }, style]}
    >
      <Icon name={icon} size={size} color={color} />
      {badge ? <View style={[styles.dot, { backgroundColor: t.colors.accent, borderColor: t.colors.bg }]} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  dot: { position: 'absolute', top: 9, right: 9, width: 9, height: 9, borderRadius: 5, borderWidth: 1.5 },
});
