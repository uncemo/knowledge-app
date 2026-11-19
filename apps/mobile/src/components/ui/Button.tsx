import { ActivityIndicator, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme, type IconName } from '@/src/theme';
import { Icon } from './Icon';
import { Text } from './Text';

export type ButtonProps = {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary' | 'plain' | 'danger';
  size?: 'md' | 'sm';
  icon?: IconName;
  loading?: boolean;
  disabled?: boolean;
  fullWidth?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

/** 44 pt high (sm: 36 with hitSlop to reach 44). One primary action per area. */
export function Button({
  label,
  onPress,
  variant = 'primary',
  size = 'md',
  icon,
  loading,
  disabled,
  fullWidth,
  accessibilityLabel,
  accessibilityHint,
  style,
  testID,
}: ButtonProps) {
  const t = useTheme();
  const inactive = disabled || loading;
  const palette = {
    primary: { bg: t.colors.accent, fg: t.colors.onAccent, border: 'transparent' },
    secondary: { bg: t.colors.surfaceAlt, fg: t.colors.text, border: 'transparent' },
    plain: { bg: 'transparent', fg: t.colors.accent, border: 'transparent' },
    danger: { bg: t.colors.danger, fg: t.colors.onAccent, border: 'transparent' },
  }[variant];
  const height = size === 'sm' ? 36 : 44;
  return (
    <Pressable
      onPress={onPress}
      disabled={inactive}
      hitSlop={size === 'sm' ? 4 : undefined}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!inactive, busy: !!loading }}
      testID={testID}
      style={({ pressed }) => [
        styles.base,
        {
          minHeight: height,
          paddingHorizontal: variant === 'plain' ? t.spacing.sm : size === 'sm' ? t.spacing.md : t.spacing.lg,
          backgroundColor: palette.bg,
          borderRadius: t.radii.md,
          opacity: disabled && !loading ? 0.45 : pressed ? 0.7 : 1,
          alignSelf: fullWidth ? 'stretch' : 'flex-start',
        },
        style,
      ]}
    >
      <View style={styles.content}>
        {loading ? (
          <ActivityIndicator size="small" color={palette.fg} accessibilityElementsHidden />
        ) : icon ? (
          <Icon name={icon} size={size === 'sm' ? 16 : 18} color={palette.fg} />
        ) : null}
        <Text
          variant={size === 'sm' ? 'subhead' : 'callout'}
          color={palette.fg}
          style={[styles.label, fullWidth && styles.wrapLabel]}
          numberOfLines={fullWidth ? 2 : 1}
        >
          {label}
        </Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: { justifyContent: 'center', alignItems: 'center' },
  content: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  label: { fontWeight: '600' },
  wrapLabel: { flexShrink: 1, textAlign: 'center' },
});
