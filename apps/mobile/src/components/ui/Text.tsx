import { Text as RNText, type StyleProp, type TextProps as RNTextProps, type TextStyle } from 'react-native';
import { useTheme, type TypeVariant } from '@/src/theme';

export type TextTone = 'default' | 'muted' | 'faint' | 'accent' | 'danger' | 'success' | 'warning' | 'onAccent';

export type TextProps = Omit<RNTextProps, 'style'> & {
  variant?: TypeVariant;
  tone?: TextTone;
  /** Overrides tone. */
  color?: string;
  style?: StyleProp<TextStyle>;
  testID?: string;
};

/** The only text component (DESIGN.md 5). Dynamic Type on, capped at 1.4x. */
export function Text({ variant = 'body', tone = 'default', color, style, ...rest }: TextProps) {
  const t = useTheme();
  const toneColor: Record<TextTone, string> = {
    default: t.colors.text,
    muted: t.colors.textMuted,
    faint: t.colors.textFaint,
    accent: t.colors.accent,
    danger: t.colors.danger,
    success: t.colors.success,
    warning: t.colors.warning,
    onAccent: t.colors.onAccent,
  };
  return (
    <RNText
      maxFontSizeMultiplier={t.maxFontSizeMultiplier}
      {...rest}
      style={[t.type[variant], { color: color ?? toneColor[tone] }, style]}
    />
  );
}
