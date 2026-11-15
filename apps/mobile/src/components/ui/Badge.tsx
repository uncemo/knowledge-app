import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme, type IconName } from '@/src/theme';
import { Icon } from './Icon';
import { Text } from './Text';

/** A small icon + label pill. */
export function Pill({ icon, label, color, background, style, testID }: { icon?: IconName; label: string; color: string; background: string; style?: StyleProp<ViewStyle>; testID?: string }) {
  const t = useTheme();
  return (
    <View testID={testID} style={[styles.pill, { backgroundColor: background, borderRadius: t.radii.pill }, style]}>
      {icon ? <Icon name={icon} size={12} color={color} /> : null}
      <Text variant="caption" color={color} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

/** Kind badge: icon + label in the kind's colours. */
export function KindBadge({ type, style, testID }: { type: string; style?: StyleProp<ViewStyle>; testID?: string }) {
  const t = useTheme();
  const k = t.kind(type);
  return <Pill icon={k.icon} label={k.label} color={k.color} background={k.tint} style={style} testID={testID} />;
}

/** "You" on the owner's page, "Assistant" on the agent's page. Shown alongside the kind badge. */
export function SelfBadge({ thing, style }: { thing: { is_self?: boolean; is_agent?: boolean }; style?: StyleProp<ViewStyle> }) {
  const t = useTheme();
  if (thing.is_self) return <Pill icon="person-circle" label="You" color={t.colors.accent} background={t.colors.accentSoft} style={style} />;
  if (thing.is_agent)
    return <Pill icon="hardware-chip" label="Assistant" color={t.colors.textMuted} background={t.colors.surfaceAlt} style={style} />;
  return null;
}

const styles = StyleSheet.create({
  pill: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 2, alignSelf: 'flex-start' },
});
