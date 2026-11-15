import { useEffect, useState } from 'react';
import { Animated, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useReduceMotion } from '@/src/lib/motion';
import { useTheme } from '@/src/theme';

export type SkeletonProps = {
  variant: 'row' | 'card' | 'header' | 'tile';
  count?: number;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

/** First-load placeholders matching the layout. No text. Pulse off with Reduce Motion. */
export function Skeleton({ variant, count = 1, style, testID }: SkeletonProps) {
  const t = useTheme();
  const reduce = useReduceMotion();
  const pulse = useState(() => new Animated.Value(0.55))[0];
  useEffect(() => {
    if (reduce) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 700, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0.55, duration: 700, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse, reduce]);

  const block = (w: ViewStyle['width'], h: number, r = 6): ViewStyle => ({
    width: w,
    height: h,
    borderRadius: r,
    backgroundColor: t.colors.surfaceAlt,
  });

  const one = (i: number) => {
    switch (variant) {
      case 'row':
        return (
          <View key={i} style={[styles.row, { borderBottomWidth: t.sizes.hairline, borderBottomColor: t.colors.border }]}>
            <View style={block(36, 36, 18)} />
            <View style={styles.lines}>
              <View style={block('60%', 14)} />
              <View style={block('35%', 12)} />
            </View>
          </View>
        );
      case 'card':
        return (
          <View key={i} style={[styles.card, { backgroundColor: t.colors.surface, borderRadius: t.radii.md, borderColor: t.colors.border, borderWidth: t.sizes.hairline }]}>
            <View style={block('30%', 12)} />
            <View style={block('80%', 16)} />
            <View style={block('55%', 14)} />
          </View>
        );
      case 'header':
        return (
          <View key={i} style={styles.header}>
            <View style={block(56, 56, 28)} />
            <View style={block('55%', 22)} />
            <View style={block('30%', 14)} />
          </View>
        );
      case 'tile':
        return <View key={i} style={[block('31%', 0, t.radii.sm), styles.tile]} />;
    }
  };

  return (
    <Animated.View
      style={[{ opacity: reduce ? 0.8 : pulse }, variant === 'tile' ? styles.grid : null, style]}
      accessibilityLabel="Loading"
      accessibilityRole="progressbar"
      testID={testID}
    >
      {Array.from({ length: count }, (_, i) => one(i))}
    </Animated.View>
  );
}

/** Same as Skeleton (DESIGN.md names both). */
export const LoadingState = Skeleton;

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12 },
  lines: { flex: 1, gap: 6 },
  card: { padding: 16, gap: 10, marginBottom: 12 },
  header: { gap: 10, paddingVertical: 16 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  tile: { aspectRatio: 1, height: undefined },
});
