import Ionicons from '@expo/vector-icons/Ionicons';
import type { StyleProp, TextStyle } from 'react-native';
import type { IconName } from '@/src/theme';

/** Ionicons, decorative by default (hidden from screen readers; the label goes on the control). */
export function Icon({ name, size = 20, color, style }: { name: IconName; size?: number; color: string; style?: StyleProp<TextStyle> }) {
  return (
    <Ionicons
      name={name}
      size={size}
      color={color}
      style={style}
      accessibilityElementsHidden
      importantForAccessibility="no"
    />
  );
}
