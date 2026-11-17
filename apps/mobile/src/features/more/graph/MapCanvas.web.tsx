/**
 * The map canvas on web: CanvasKit (public/canvaskit.wasm) must load before any Skia module runs,
 * and routes are pre-rendered in Node, so the Skia canvas is imported lazily, only in the browser.
 */
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { WithSkiaWeb } from '@shopify/react-native-skia/lib/module/web';
import { useTheme } from '@/src/theme';
import type { MapCanvasProps } from './mapTypes';

function Loading() {
  const t = useTheme();
  return (
    <View style={[styles.fill, { backgroundColor: t.colors.bg }]} accessible accessibilityLabel="Loading the map" accessibilityLiveRegion="polite">
      <ActivityIndicator color={t.colors.textMuted} />
    </View>
  );
}

export function MapCanvas(props: MapCanvasProps) {
  return (
    <WithSkiaWeb
      opts={{ locateFile: (file: string) => `/${file}` }}
      getComponent={() => import('./canvas/SkiaMap')}
      componentProps={props}
      fallback={<Loading />}
    />
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
