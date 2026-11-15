import { useMemo, useState } from 'react';
import { FlatList, Modal, Platform, Pressable, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTags } from '@/src/api';
import { Button, EmptyState, ErrorState, Icon, SearchField, Skeleton, Text } from '@/src/components/ui';
import { haptics, plural, splitTag } from '@/src/lib';
import { useTheme } from '@/src/theme';

export type TagSheetProps = {
  visible: boolean;
  selected: string[];
  onDone: (tags: string[]) => void;
  onClose: () => void;
};

/**
 * Pick tags for the map (multi-select). Only tags that are on at least one page are listed:
 * a tag that is only on lines or notes could never match a page.
 */
export function TagSheet({ visible, selected, onDone, onClose }: TagSheetProps) {
  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle={Platform.OS === 'ios' ? 'pageSheet' : undefined}
      transparent={Platform.OS !== 'ios'}
      onRequestClose={onClose}
    >
      {visible ? <SheetBody initial={selected} onDone={onDone} onClose={onClose} /> : null}
    </Modal>
  );
}

function SheetBody({ initial, onDone, onClose }: { initial: string[]; onDone: (tags: string[]) => void; onClose: () => void }) {
  const t = useTheme();
  const tags = useTags();
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<string[]>(initial);

  const list = useMemo(() => {
    const needle = q.trim().toLowerCase().replace(/^#/, '');
    return (tags.data ?? []).filter((tag) => tag.things > 0 && (!needle || tag.name.toLowerCase().includes(needle)));
  }, [tags.data, q]);

  const toggle = (name: string) => {
    haptics.selection();
    setPicked((p) => (p.includes(name) ? p.filter((x) => x !== name) : [...p, name]));
  };

  const sheet = (
    <SafeAreaView
      edges={Platform.OS === 'ios' ? ['bottom'] : ['top', 'bottom']}
      style={[
        styles.sheet,
        { backgroundColor: t.colors.bg },
        Platform.OS !== 'ios' ? [styles.floating, { borderColor: t.colors.border, borderRadius: t.radii.lg }] : null,
      ]}
    >
      <View style={[styles.head, { paddingHorizontal: t.spacing.gutter }]}>
        <Button label="Cancel" variant="plain" onPress={onClose} />
        <Text variant="headline" accessibilityRole="header">
          Tags
        </Text>
        <Button label="Done" variant="plain" onPress={() => onDone(picked)} />
      </View>
      <View style={{ paddingHorizontal: t.spacing.gutter, gap: t.spacing.sm }}>
        <SearchField value={q} onChangeText={setQ} placeholder="Find a tag" />
        <Text variant="footnote" tone="muted">
          Pages must have every tag you pick.
        </Text>
      </View>
      {tags.isPending ? (
        <View style={{ paddingHorizontal: t.spacing.gutter }}>
          <Skeleton variant="row" count={8} />
        </View>
      ) : tags.isError && !tags.data ? (
        <ErrorState error={tags.error} onRetry={() => void tags.refetch()} />
      ) : (
        <FlatList
          data={list}
          keyExtractor={(tag) => tag.name}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingHorizontal: t.spacing.gutter, paddingBottom: t.spacing.xxl }}
          ListEmptyComponent={
            q.trim() ? (
              <EmptyState compact title={`No tag called "${q.trim()}".`} />
            ) : (
              <EmptyState compact icon="pricetags-outline" title="No tags yet." body="Tags are added as notes are filed." />
            )
          }
          renderItem={({ item }) => {
            const on = picked.includes(item.name);
            const { parent, leaf } = splitTag(item.name);
            return (
              <Pressable
                onPress={() => toggle(item.name)}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: on }}
                accessibilityLabel={`${item.name}, ${plural(item.things, 'page')}`}
                style={({ pressed }) => [
                  styles.row,
                  { borderBottomColor: t.colors.border, borderBottomWidth: t.sizes.hairline },
                  pressed ? { backgroundColor: t.colors.surfaceAlt } : null,
                ]}
              >
                <View style={styles.flex}>
                  <Text variant="callout" numberOfLines={1}>
                    #{parent ? <Text variant="callout" tone="faint">{parent}</Text> : null}
                    {leaf}
                  </Text>
                  <Text variant="footnote" tone="faint">
                    {plural(item.things, 'page')}
                  </Text>
                </View>
                <Icon
                  name={on ? 'checkmark-circle' : 'ellipse-outline'}
                  size={22}
                  color={on ? t.colors.accent : t.colors.textFaint}
                />
              </Pressable>
            );
          }}
        />
      )}
    </SafeAreaView>
  );

  if (Platform.OS === 'ios') return sheet;
  // Web / Android: a centred sheet over a dimmed backdrop.
  return (
    <View style={styles.backdrop}>
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close" accessibilityRole="button" />
      {sheet}
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: { flex: 1, gap: 8 },
  floating: {
    flex: 0,
    width: '100%',
    maxWidth: 520,
    height: '80%',
    alignSelf: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', justifyContent: 'flex-end', alignItems: 'stretch', padding: 0 },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 56 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, paddingVertical: 8 },
  flex: { flex: 1, minWidth: 0 },
});
