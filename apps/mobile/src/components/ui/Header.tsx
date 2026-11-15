import type { ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useOffline } from '@/src/lib/network';
import { useTheme } from '@/src/theme';
import { Text } from './Text';

export type HeaderProps = {
  title: string;
  /** largeTitle (tab screens) vs title. Default true. */
  large?: boolean;
  right?: ReactNode;
  /** Shows the "Offline" pill. Defaults to whether the server is unreachable right now. */
  offline?: boolean;
  /** Under the title row (e.g. the AI banner). */
  below?: ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

/** In-screen header for tab screens. Stack screens use the native header instead. */
export function Header({ title, large = true, right, offline, below, style, testID }: HeaderProps) {
  const t = useTheme();
  const isOffline = useOffline();
  const showOffline = offline ?? isOffline;
  return (
    <View style={[{ paddingTop: t.spacing.sm, paddingBottom: t.spacing.md }, style]} testID={testID}>
      <View style={styles.row}>
        <View style={styles.titleWrap}>
          <Text variant={large ? 'largeTitle' : 'title'} accessibilityRole="header" numberOfLines={1}>
            {title}
          </Text>
          {showOffline ? <OfflinePill /> : null}
        </View>
        {right ? <View style={styles.right}>{right}</View> : null}
      </View>
      {below ? <View style={{ marginTop: t.spacing.sm }}>{below}</View> : null}
    </View>
  );
}

export function OfflinePill() {
  const t = useTheme();
  return (
    <View
      style={[styles.pill, { backgroundColor: t.colors.surfaceAlt, borderRadius: t.radii.pill }]}
      accessibilityLabel="Offline. Showing what was loaded before."
    >
      <Text variant="caption" tone="muted">
        Offline
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44 },
  titleWrap: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 },
  right: { flexDirection: 'row', alignItems: 'center', marginRight: -10 },
  pill: { paddingHorizontal: 8, paddingVertical: 2 },
});
