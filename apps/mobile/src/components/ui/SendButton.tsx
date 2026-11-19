import { ActivityIndicator, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme } from '@/src/theme';
import { Icon } from './Icon';

/** The one Send button of Home and Ask: a 34 pt filled circle inside a 44 pt hit area. */
export function SendButton({
  enabled,
  busy,
  onPress,
  label = 'Send',
  style,
}: {
  enabled: boolean;
  busy?: boolean;
  onPress: () => void;
  label?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={!enabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !enabled, busy: !!busy }}
      hitSlop={4}
      style={({ pressed }) => [styles.hit, { opacity: pressed ? 0.7 : 1 }, style]}
    >
      <View style={[styles.circle, { backgroundColor: enabled ? t.colors.accent : t.colors.surfaceAlt }]}>
        {busy ? (
          <ActivityIndicator size="small" color={t.colors.textMuted} accessibilityElementsHidden />
        ) : (
          <Icon name="arrow-up" size={20} color={enabled ? t.colors.onAccent : t.colors.textFaint} />
        )}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  hit: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  circle: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
});
