import type { ReactNode, Ref } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { SafeAreaView, type Edge } from 'react-native-safe-area-context';
import { useTheme } from '@/src/theme';

export type ScreenProps = {
  children: ReactNode;
  /** Wrap the content in a ScrollView. Leave off when the screen renders its own FlatList. */
  scroll?: boolean;
  refreshing?: boolean;
  onRefresh?: () => void;
  /** Safe-area edges. Default: top only for tab screens; stack screens with a native header pass []. */
  edges?: Edge[];
  /** Apply the 16 pt side gutter (default true). */
  padded?: boolean;
  keyboardShouldPersistTaps?: 'always' | 'handled' | 'never';
  contentContainerStyle?: StyleProp<ViewStyle>;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  /** The ScrollView (with `scroll`), e.g. to bring something at the bottom into view. */
  scrollRef?: Ref<ScrollView>;
};

/** Safe area, background, 16 pt gutter, content max 680 wide and centred (DESIGN.md 3). */
export function Screen({
  children,
  scroll,
  refreshing = false,
  onRefresh,
  edges = ['top'],
  padded = true,
  keyboardShouldPersistTaps = 'handled',
  contentContainerStyle,
  style,
  testID,
  scrollRef,
}: ScreenProps) {
  const t = useTheme();
  const inner: ViewStyle = {
    width: '100%',
    maxWidth: t.sizes.maxContent,
    alignSelf: 'center',
    paddingHorizontal: padded ? t.spacing.gutter : 0,
  };
  return (
    <SafeAreaView edges={edges} style={[styles.fill, { backgroundColor: t.colors.bg }, style]} testID={testID}>
      {scroll ? (
        <ScrollView
          ref={scrollRef}
          style={styles.fill}
          contentContainerStyle={[inner, { paddingBottom: t.spacing.xxxl }, contentContainerStyle]}
          keyboardShouldPersistTaps={keyboardShouldPersistTaps}
          keyboardDismissMode="interactive"
          refreshControl={
            onRefresh ? (
              <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={t.colors.textMuted} />
            ) : undefined
          }
        >
          {children}
        </ScrollView>
      ) : (
        <View style={[styles.fill, inner, contentContainerStyle]}>{children}</View>
      )}
    </SafeAreaView>
  );
}

/**
 * Content style for a screen's own FlatList/SectionList (pass as contentContainerStyle):
 * the gutter, max width and bottom space Screen would give.
 */
export function useListContentStyle(): ViewStyle {
  const t = useTheme();
  return {
    width: '100%',
    maxWidth: t.sizes.maxContent,
    alignSelf: 'center',
    paddingHorizontal: t.spacing.gutter,
    paddingBottom: t.spacing.xxxl,
  };
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
