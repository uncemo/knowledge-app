import type { ReactNode } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme } from '@/src/theme';

export type CardProps = {
  children: ReactNode;
  /** 16 pt inside (default true). */
  padded?: boolean;
  /** A 4 pt top border in this colour (main object headers). */
  accentTop?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

/** Surface, 12 radius, hairline border. */
export function Card({ children, padded = true, accentTop, style, testID }: CardProps) {
  const t = useTheme();
  return (
    <View
      testID={testID}
      style={[
        {
          backgroundColor: t.colors.surface,
          borderRadius: t.radii.md,
          borderWidth: t.sizes.hairline,
          borderColor: t.colors.border,
          padding: padded ? t.spacing.lg : 0,
          overflow: 'hidden',
        },
        accentTop ? { borderTopWidth: 4, borderTopColor: accentTop } : null,
        style,
      ]}
    >
      {children}
    </View>
  );
}
