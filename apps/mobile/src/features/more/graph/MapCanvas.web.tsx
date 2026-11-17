/**
 * The map canvas on web: routes are pre-rendered in Node, so the 3D map (three.js, WebGL) is
 * imported lazily, only in the browser.
 */
import { Suspense, lazy } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { useTheme } from '@/src/theme';
import type { MapCanvasProps } from './mapTypes';

const GLMap = lazy(() => import('./gl/GLMap'));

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
    <Suspense fallback={<Loading />}>
      <GLMap {...props} />
    </Suspense>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
