import { forwardRef } from 'react';
import { Platform, Pressable, StyleSheet, TextInput, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { useTheme } from '@/src/theme';
import { Icon } from './Icon';

export type SearchFieldProps = {
  value: string;
  onChangeText: (text: string) => void;
  placeholder: string;
  autoFocus?: boolean;
  onSubmitEditing?: () => void;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

/** Search icon, text, clear button. Debounce in the screen (useDebouncedValue, 250 ms). */
export const SearchField = forwardRef<TextInput, SearchFieldProps>(function SearchField(
  { value, onChangeText, placeholder, autoFocus, onSubmitEditing, style, testID },
  ref,
) {
  const t = useTheme();
  return (
    <View
      style={[
        styles.wrap,
        { backgroundColor: t.colors.surfaceAlt, borderRadius: t.radii.md, paddingLeft: t.spacing.md },
        style,
      ]}
    >
      <Icon name="search-outline" size={18} color={t.colors.textMuted} />
      <TextInput
        ref={ref}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={t.colors.textFaint}
        autoFocus={autoFocus}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="search"
        clearButtonMode="never"
        onSubmitEditing={onSubmitEditing}
        accessibilityLabel={placeholder}
        maxFontSizeMultiplier={t.maxFontSizeMultiplier}
        testID={testID}
        style={[styles.input, t.type.body, { color: t.colors.text }, Platform.OS === 'web' ? webNoOutline : null]}
      />
      {value ? (
        <Pressable onPress={() => onChangeText('')} accessibilityRole="button" accessibilityLabel="Clear search" style={styles.clear}>
          <Icon name="close-circle" size={18} color={t.colors.textFaint} />
        </Pressable>
      ) : null}
    </View>
  );
});

/** The field's own rounded box shows focus; the browser's focus ring inside it is noise. */
const webNoOutline = { outlineStyle: 'none' } as unknown as TextStyle;

const styles = StyleSheet.create({
  wrap: { flexDirection: 'row', alignItems: 'center', minHeight: 44, gap: 8 },
  input: { flex: 1, paddingVertical: 10, minHeight: 44 },
  clear: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
});
