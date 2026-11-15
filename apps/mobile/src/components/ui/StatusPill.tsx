import { useEffect, useState } from 'react';
import { Animated, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import type { EntryStatus } from '@/src/api/types';
import { STATUS_LABELS } from '@/src/lib/kinds';
import { useReduceMotion } from '@/src/lib/motion';
import { useTheme } from '@/src/theme';
import { Icon } from './Icon';
import { Text } from './Text';

/** Waiting / Filing (with dots) / Filed / Couldn't file. Exactly these words (rule 16). */
export function StatusPill({ status, style, testID }: { status: EntryStatus; style?: StyleProp<ViewStyle>; testID?: string }) {
  const t = useTheme();
  const look = {
    pending: { color: t.colors.warning, bg: t.colors.warningSoft, icon: 'time-outline' as const },
    processing: { color: t.colors.accent, bg: t.colors.accentSoft, icon: null },
    done: { color: t.colors.success, bg: 'transparent', icon: 'checkmark-circle' as const },
    failed: { color: t.colors.danger, bg: t.colors.dangerSoft, icon: 'alert-circle' as const },
  }[status] ?? { color: t.colors.textMuted, bg: t.colors.surfaceAlt, icon: null };
  const label = STATUS_LABELS[status] ?? status;
  return (
    <View
      style={[styles.pill, { backgroundColor: look.bg, borderRadius: t.radii.pill, paddingHorizontal: look.bg === 'transparent' ? 0 : 8 }, style]}
      accessibilityLabel={label}
      testID={testID}
    >
      {look.icon ? <Icon name={look.icon} size={12} color={look.color} /> : null}
      <Text variant="caption" color={look.color}>
        {label}
      </Text>
      {status === 'processing' ? <Dots color={look.color} /> : null}
    </View>
  );
}

/** Three dots that pulse in turn ("Thinking...", "Filing"). Static with Reduce Motion. */
export function Dots({ color, size = 4 }: { color: string; size?: number }) {
  const reduce = useReduceMotion();
  const values = useState(() => [0, 1, 2].map(() => new Animated.Value(0.3)))[0];
  useEffect(() => {
    if (reduce) return;
    const anim = Animated.loop(
      Animated.stagger(
        160,
        values.map((v) =>
          Animated.sequence([
            Animated.timing(v, { toValue: 1, duration: 240, useNativeDriver: true }),
            Animated.timing(v, { toValue: 0.3, duration: 240, useNativeDriver: true }),
          ]),
        ),
      ),
    );
    anim.start();
    return () => anim.stop();
  }, [reduce, values]);
  return (
    <View style={styles.dots} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {values.map((v, i) => (
        <Animated.View key={i} style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color, opacity: reduce ? 0.7 : v }} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  pill: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 2, alignSelf: 'flex-start' },
  dots: { flexDirection: 'row', gap: 3, alignItems: 'center', marginLeft: 1 },
});
