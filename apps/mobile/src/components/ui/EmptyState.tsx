import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme, type IconName } from '@/src/theme';
import { Button } from './Button';
import { Icon } from './Icon';
import { Text } from './Text';

export type EmptyStateProps = {
  icon?: IconName;
  title: string;
  body?: string;
  action?: { label: string; onPress: () => void; icon?: IconName; variant?: 'primary' | 'secondary'; loading?: boolean };
  /** Less vertical space (inside a section). */
  compact?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

/** Centred, muted. */
export function EmptyState({ icon, title, body, action, compact, style, testID }: EmptyStateProps) {
  const t = useTheme();
  return (
    <View style={[styles.wrap, { paddingVertical: compact ? t.spacing.xl : t.spacing.xxxl }, style]} testID={testID}>
      {icon ? <Icon name={icon} size={compact ? 28 : 36} color={t.colors.textFaint} /> : null}
      <Text variant="headline" tone="muted" style={styles.center}>
        {title}
      </Text>
      {body ? (
        <Text variant="subhead" tone="faint" style={[styles.center, styles.body]}>
          {body}
        </Text>
      ) : null}
      {action ? (
        <Button
          label={action.label}
          onPress={action.onPress}
          icon={action.icon}
          loading={action.loading}
          variant={action.variant ?? 'secondary'}
          style={{ marginTop: t.spacing.sm, alignSelf: 'center' }}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 16 },
  center: { textAlign: 'center' },
  body: { maxWidth: 340 },
});
