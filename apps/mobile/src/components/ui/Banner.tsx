import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useAiStatus, AI_OFF_TEXT } from '@/src/lib/aiStatus';
import { useTheme, type IconName } from '@/src/theme';
import { Button } from './Button';
import { Icon } from './Icon';
import { Text } from './Text';

export type BannerProps = {
  tone: 'warning' | 'danger' | 'info';
  text: string;
  action?: { label: string; onPress: () => void };
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

export function Banner({ tone, text, action, style, testID }: BannerProps) {
  const t = useTheme();
  const look: { fg: string; bg: string; icon: IconName } = {
    warning: { fg: t.colors.warning, bg: t.colors.warningSoft, icon: 'alert-circle-outline' as IconName },
    danger: { fg: t.colors.danger, bg: t.colors.dangerSoft, icon: 'alert-circle-outline' as IconName },
    info: { fg: t.colors.accent, bg: t.colors.accentSoft, icon: 'information-circle-outline' as IconName },
  }[tone];
  return (
    <View
      testID={testID}
      accessibilityRole="alert"
      style={[styles.wrap, { backgroundColor: look.bg, borderRadius: t.radii.md, padding: t.spacing.md }, style]}
    >
      <Icon name={look.icon} size={18} color={look.fg} />
      <Text variant="subhead" style={styles.text}>
        {text}
      </Text>
      {action ? <Button label={action.label} onPress={action.onPress} variant="plain" size="sm" /> : null}
    </View>
  );
}

/** "The assistant isn't set up on your server yet." Renders only when that is known. */
export function AiBanner({ style }: { style?: StyleProp<ViewStyle> }) {
  const { unavailable } = useAiStatus();
  if (!unavailable) return null;
  return <Banner tone="warning" text={AI_OFF_TEXT} style={style} />;
}

const styles = StyleSheet.create({
  wrap: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  text: { flex: 1 },
});
