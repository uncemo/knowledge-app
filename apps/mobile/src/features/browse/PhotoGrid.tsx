import { useState } from 'react';
import { Pressable, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { AuthImage, KindIcon } from '@/src/components/ui';
import { openThing } from '@/src/lib/nav';
import { displayName } from '@/src/lib/text';
import { useTheme } from '@/src/theme';

export type PhotoTileThing = { id: string; name: string; type: string; file_entry_id: string | null };

const GAP = 6;
const COLUMNS = 3;

/** A 3-column grid of square photo tiles. Tap a tile -> the photo's page. */
export function PhotoGrid({ photos }: { photos: PhotoTileThing[] }) {
  const [width, setWidth] = useState(0);
  const onLayout = (e: LayoutChangeEvent) => setWidth(Math.floor(e.nativeEvent.layout.width));
  const size = width > 0 ? Math.floor((width - GAP * (COLUMNS - 1)) / COLUMNS) : 0;
  return (
    <View onLayout={onLayout} style={styles.grid}>
      {size > 0 ? photos.map((p) => <PhotoTile key={p.id} photo={p} size={size} />) : null}
    </View>
  );
}

export function PhotoTile({ photo, size }: { photo: PhotoTileThing; size: number }) {
  const t = useTheme();
  const name = displayName(photo);
  return (
    <Pressable
      onPress={() => openThing(photo)}
      accessibilityRole="button"
      accessibilityLabel={`Photo: ${name}`}
      accessibilityHint="Opens the page"
      style={({ pressed }) => [{ width: size, height: size, borderRadius: t.radii.sm, overflow: 'hidden', opacity: pressed ? 0.7 : 1 }]}
    >
      {photo.file_entry_id ? (
        <AuthImage entryId={photo.file_entry_id} style={{ width: size, height: size }} />
      ) : (
        <View style={[styles.empty, { width: size, height: size, backgroundColor: t.colors.surfaceAlt }]}>
          <KindIcon type="photo" size={22} />
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: GAP },
  empty: { alignItems: 'center', justifyContent: 'center' },
});
