import { useEffect, useState, type ReactNode } from 'react';
import { Animated, type StyleProp, type ViewStyle } from 'react-native';
import { useReduceMotion } from '@/src/lib/motion';
import { motion } from '@/src/theme';

/** New turns and cards fade in with an 8 pt rise (fade only with Reduce Motion). */
export function FadeIn({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const reduce = useReduceMotion();
  const [v] = useState(() => new Animated.Value(0));
  useEffect(() => {
    Animated.timing(v, { toValue: 1, duration: motion.slow, useNativeDriver: true }).start();
  }, [v]);
  const translateY = reduce ? 0 : v.interpolate({ inputRange: [0, 1], outputRange: [motion.rise, 0] });
  return <Animated.View style={[{ opacity: v, transform: [{ translateY }] }, style]}>{children}</Animated.View>;
}
