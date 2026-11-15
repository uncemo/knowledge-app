import { View, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme } from '@/src/theme';
import { Icon } from './Icon';

export type KindIconProps = {
  type: string;
  /** Icon size; with `tinted` the circle is about 1.75x this. */
  size?: number;
  /** Draw a circle in the kind's tint behind the icon. */
  tinted?: boolean;
  /** Outer size when tinted (overrides the 1.75x default). */
  circle?: number;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

/** The kind's icon in its colour (DESIGN.md 3, "Object kinds"). */
export function KindIcon({ type, size = 18, tinted, circle, style, testID }: KindIconProps) {
  const t = useTheme();
  const k = t.kind(type);
  if (!tinted) return <Icon name={k.icon} size={size} color={k.color} style={style as never} />;
  const outer = circle ?? Math.round(size * 1.75);
  return (
    <View
      testID={testID}
      style={[
        { width: outer, height: outer, borderRadius: outer / 2, backgroundColor: k.tint, alignItems: 'center', justifyContent: 'center' },
        style,
      ]}
    >
      <Icon name={k.icon} size={size} color={k.color} />
    </View>
  );
}
