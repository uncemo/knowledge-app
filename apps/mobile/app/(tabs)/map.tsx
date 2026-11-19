import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, ActivityIndicator, Keyboard, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { GRAPH_LIMIT, useGraph } from '@/src/api';
import { EmptyState, ErrorState, Icon, ObjectRow, SearchField, Text, useKeyboardHeight } from '@/src/components/ui';
import { fullName, peekCounts } from '@/src/features/more/graph/focus';
import { placeGraph } from '@/src/features/more/graph/layoutEngine';
import { readCamera, readSnapshot, saveCamera, saveSnapshotSoon, type CachedMap } from '@/src/features/more/graph/mapCache';
import { MapCanvas } from '@/src/features/more/graph/MapCanvas';
import { MapKey } from '@/src/features/more/graph/MapKey';
import type { CameraRequest, MapCamera, MapNode, MapScene } from '@/src/features/more/graph/mapTypes';
import { NodeCard } from '@/src/features/more/graph/NodeCard';
import { PeekCard } from '@/src/features/more/graph/PeekCard';
import { prepareGraph, sameGraph, searchIndex, searchPages } from '@/src/features/more/graph/prepare';
import { formatCount, haptics, openThing, useReduceMotion } from '@/src/lib';
import { useTheme } from '@/src/theme';

/** Room kept for the peek card before it has measured itself. */
const PEEK_GUESS = 150;
const NO_FRESH: ReadonlySet<number> = new Set();

/**
 * Map (DESIGN.md 4.9, MAP.md): one simple map of everything, like a city map. The last map shows
 * at once from the device; GET /graph refreshes it in the background, and new pages are placed
 * next to their neighbours without moving the rest.
 */
export default function MapScreen() {
  const t = useTheme();
  const safe = useSafeAreaInsets();
  // The keyboard covers the tab bar (49 pt + the home indicator), so only the rest overlaps the map.
  const keyboard = useKeyboardHeight();
  const keyboardInset = keyboard > 0 ? Math.max(0, keyboard - (49 + safe.bottom)) + 8 : 0;
  const reduceMotion = useReduceMotion();
  const graphQ = useGraph();

  // ---- the map on the device, read once
  const [boot, setBoot] = useState<{ camera: MapCamera | null } | null>(null);
  const [scene, setScene] = useState<MapScene | null>(null);
  /** The last finished layout: the base new pages are placed against. */
  const placedRef = useRef<CachedMap | null>(null);
  useEffect(() => {
    let alive = true;
    void Promise.all([readSnapshot(), readCamera()]).then(([cached, camera]) => {
      if (!alive) return;
      if (cached && !placedRef.current) {
        placedRef.current = cached;
        setScene({ graph: cached.graph, x: cached.x, y: cached.y, z: cached.z, settling: false, fresh: NO_FRESH });
      }
      setBoot({ camera });
    });
    return () => {
      alive = false;
    };
  }, []);

  // ---- the server's map, placed against what is already there
  const serverGraph = useMemo(() => (graphQ.data ? prepareGraph(graphQ.data) : null), [graphQ.data]);
  const [layoutFailed, setLayoutFailed] = useState<string | null>(null);
  const [layoutTry, setLayoutTry] = useState(0);
  useEffect(() => {
    if (!boot || !serverGraph) return;
    const base = placedRef.current;
    if (base && sameGraph(base.graph, serverGraph)) return;
    const job = placeGraph(serverGraph, base, (p) =>
      setScene({ graph: serverGraph, x: p.x, y: p.y, z: p.z, settling: true, fresh: NO_FRESH }),
    );
    job.promise.then(
      (p) => {
        const done: CachedMap = { graph: serverGraph, x: p.x, y: p.y, z: p.z, loose: p.loose };
        placedRef.current = done;
        setLayoutFailed(null);
        setScene({ ...done, settling: false, fresh: p.fresh });
        saveSnapshotSoon(done);
      },
      () => setLayoutFailed(serverGraph.signature),
    );
    return job.cancel;
  }, [boot, serverGraph, layoutTry]);

  const graph = scene?.graph ?? null;

  // ---- focus (a page tapped or found) and the full card
  const [focusId, setFocusId] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const focusIndex = graph && focusId ? (graph.index.get(focusId) ?? -1) : -1;
  const focusNode = graph && focusIndex >= 0 ? graph.nodes[focusIndex] : null;

  const [cameraReq, setCameraReq] = useState<CameraRequest | null>(null);
  const fly = (id: string) => setCameraReq((prev) => ({ kind: 'fly', id, nonce: (prev?.nonce ?? 0) + 1 }));
  const fit = () => {
    haptics.selection();
    setCameraReq((prev) => ({ kind: 'fit', nonce: (prev?.nonce ?? 0) + 1 }));
  };

  const announce = (n: MapNode) => {
    if (Platform.OS === 'web') return;
    AccessibilityInfo.announceForAccessibility(`${fullName(n)}, ${t.kind(n.kind).label} focused`);
  };

  const focus = (n: MapNode) => {
    haptics.selection();
    setFocusId(n.id);
    announce(n);
  };

  const onTapNode = (id: string | null) => {
    Keyboard.dismiss();
    if (id && focusNode && id === focusNode.id) {
      setPicked(id);
      return;
    }
    const i = id && graph ? graph.index.get(id) : undefined;
    if (graph && i !== undefined) focus(graph.nodes[i]);
    else setFocusId(null);
  };

  // ---- Find a page: local over the loaded map
  const [text, setText] = useState('');
  const folded = useMemo(() => (graph ? searchIndex(graph) : []), [graph]);
  const searching = text.trim().length > 0;
  const results = graph && searching ? searchPages(graph, folded, text, 8) : [];
  const pick = (n: MapNode) => {
    Keyboard.dismiss();
    setText('');
    focus(n);
    fly(n.id);
  };

  // ---- overlays measure themselves so the map keeps clear of them
  const [barH, setBarH] = useState(0);
  const [peekH, setPeekH] = useState(0);
  const [keyH, setKeyH] = useState(0);
  const [filterKinds, setFilterKinds] = useState<string[]>([]);
  const barBottom = barH || safe.top + 60;

  // ---- what to show
  const hasMap = !!scene && scene.graph.nodes.length > 0;
  let body: ReactNode;
  if (!scene) {
    if (graphQ.isError) body = <ErrorState error={graphQ.error} onRetry={() => void graphQ.refetch()} />;
    else if (layoutFailed && layoutFailed === serverGraph?.signature) {
      body = (
        <EmptyState
          icon="alert-circle-outline"
          title="Couldn't arrange the map."
          body="Try again in a moment."
          action={{ label: 'Try again', onPress: () => setLayoutTry((n) => n + 1) }}
        />
      );
    } else body = <Centered text="Loading the map..." />;
  } else if (!hasMap) {
    body = (
      <EmptyState icon="git-network-outline" title="Your map is empty" body="Pages and lines appear here as you add notes." />
    );
  }

  const updateFailed = hasMap && (graphQ.isError || (!!layoutFailed && layoutFailed === serverGraph?.signature));
  const capped = hasMap && !!graphQ.data && graphQ.data.nodes.length >= GRAPH_LIMIT;
  let pill: ReactNode = null;
  if (updateFailed) {
    pill = (
      <Pill>
        <Text variant="footnote" tone="muted">
          Couldn&apos;t update the map.
        </Text>
        <Pressable
          onPress={() => {
            if (graphQ.isError) void graphQ.refetch();
            else setLayoutTry((n) => n + 1);
          }}
          accessibilityRole="button"
          accessibilityLabel="Try again"
          hitSlop={12}
          style={styles.pillAction}
        >
          <Text variant="footnote" color={t.colors.accent} style={styles.bold}>
            Try again
          </Text>
        </Pressable>
      </Pill>
    );
  } else if (scene?.settling) {
    pill = (
      <Pill>
        <Text variant="footnote" tone="muted">
          Arranging...
        </Text>
      </Pill>
    );
  } else if (capped) {
    pill = (
      <Pill>
        <Text variant="footnote" tone="muted">
          Showing the oldest {formatCount(GRAPH_LIMIT)} pages.
        </Text>
      </Pill>
    );
  }
  const refreshing = hasMap && graphQ.isFetching && !scene?.settling && !updateFailed;

  return (
    <View style={[styles.fill, { backgroundColor: t.colors.bg }]}>
      {hasMap && scene ? (
        <MapCanvas
          scene={scene}
          focusId={focusNode ? focusNode.id : null}
          filterKinds={filterKinds}
          onTapNode={onTapNode}
          camera={cameraReq}
          initialCamera={boot?.camera ?? null}
          onCameraIdle={saveCamera}
          insets={{ top: barBottom + 8, bottom: focusNode ? (peekH || PEEK_GUESS) + 24 : keyH + 24 }}
          reduceMotion={reduceMotion}
          accessibilityLabel={`Map of ${formatCount(scene.graph.nodes.length)} pages. Use Find a page to go to one.`}
        />
      ) : (
        <View style={[styles.fill, { paddingTop: safe.top, paddingHorizontal: t.spacing.gutter }]}>{body}</View>
      )}

      {hasMap ? (
        <>
          {/* Top bar: Find a page and fit, over a strip of the background so names do not show through. */}
          <View
            style={[styles.bar, { paddingTop: safe.top + t.spacing.sm, backgroundColor: `${t.colors.bg}EB` }]}
            onLayout={(e) => setBarH(Math.round(e.nativeEvent.layout.height))}
          >
            <View style={[styles.barRow, { paddingHorizontal: t.spacing.gutter, gap: t.spacing.sm, maxWidth: t.sizes.maxContent }]}>
              <SearchField
                value={text}
                onChangeText={setText}
                placeholder="Find a page"
                style={styles.grow}
                onSubmitEditing={() => {
                  if (results[0]) pick(results[0]);
                }}
              />
              <Pressable
                onPress={fit}
                accessibilityRole="button"
                accessibilityLabel="Fit the whole map"
                style={({ pressed }) => [
                  styles.fit,
                  { backgroundColor: t.colors.surface, borderColor: t.colors.border, opacity: pressed ? 0.6 : 1 },
                  Platform.OS === 'web' ? styles.webShadow : styles.shadow,
                ]}
              >
                <Icon name="scan-outline" size={20} color={t.colors.text} />
              </Pressable>
            </View>
          </View>

          {pill ? (
            <View style={[styles.pillWrap, { top: barBottom + t.spacing.sm }]} pointerEvents="box-none">
              {pill}
            </View>
          ) : null}
          {refreshing ? (
            <View style={[styles.refreshing, { top: barBottom + t.spacing.sm, right: t.spacing.gutter }]} pointerEvents="none">
              <ActivityIndicator size="small" color={t.colors.textFaint} accessibilityLabel="Updating the map" />
            </View>
          ) : null}

          {!focusNode && graph && !searching ? (
            <View style={[styles.key, { left: t.spacing.gutter, right: t.spacing.gutter }]} pointerEvents="box-none">
              <MapKey
                graph={graph}
                selected={filterKinds}
                onChange={setFilterKinds}
                onLayout={(e) => setKeyH(Math.round(e.nativeEvent.layout.height))}
              />
            </View>
          ) : null}

          {focusNode && graph && !searching ? (
            <View style={styles.peek} pointerEvents="box-none">
              <PeekCard
                node={focusNode}
                counts={peekCounts(graph, focusIndex)}
                reduceMotion={reduceMotion}
                onLayout={(e) => setPeekH(Math.round(e.nativeEvent.layout.height))}
                onSeeAll={() => setPicked(focusNode.id)}
                onOpen={() => openThing({ id: focusNode.id, type: focusNode.type })}
                onClose={() => setFocusId(null)}
              />
            </View>
          ) : null}

          {searching ? (
            <View style={[styles.results, { top: barBottom, bottom: keyboardInset, paddingHorizontal: t.spacing.gutter }]} pointerEvents="box-none">
              <ScrollView
                keyboardShouldPersistTaps="handled"
                style={[
                  styles.resultCard,
                  { backgroundColor: t.colors.surface, borderColor: t.colors.border, borderRadius: t.radii.lg, maxWidth: t.sizes.maxContent - 2 * t.spacing.gutter },
                  Platform.OS === 'web' ? styles.webShadow : styles.shadow,
                ]}
                contentContainerStyle={{ paddingHorizontal: t.spacing.md }}
              >
                {results.length === 0 ? (
                  <Text variant="subhead" tone="muted" style={styles.resultNote}>
                    No pages match “{text.trim()}”.
                  </Text>
                ) : (
                  results.map((n, i) => (
                    <ObjectRow
                      key={n.id}
                      hideBadge
                      thing={{ id: n.id, name: n.name, type: n.kind, is_self: n.is_self, is_agent: n.is_agent, holder: n.holder }}
                      separator={i < results.length - 1}
                      onPress={() => pick(n)}
                    />
                  ))
                )}
              </ScrollView>
            </View>
          ) : null}
        </>
      ) : null}

      <NodeCard id={picked} onClose={() => setPicked(null)} />
    </View>
  );
}

function Pill({ children }: { children: ReactNode }) {
  const t = useTheme();
  return (
    <View
      style={[styles.pill, { backgroundColor: t.colors.surface, borderColor: t.colors.border, borderRadius: t.radii.pill, gap: t.spacing.sm }]}
      accessibilityLiveRegion="polite"
    >
      {children}
    </View>
  );
}

function Centered({ text }: { text: string }) {
  const t = useTheme();
  return (
    <View style={styles.centered} accessibilityLiveRegion="polite">
      <ActivityIndicator size="small" color={t.colors.textMuted} />
      <Text variant="subhead" tone="muted">
        {text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  grow: { flex: 1 },
  bold: { fontWeight: '600' },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10 },
  bar: { position: 'absolute', top: 0, left: 0, right: 0, paddingBottom: 8 },
  barRow: { flexDirection: 'row', alignItems: 'center', width: '100%', alignSelf: 'center' },
  fit: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth,
  },
  shadow: { shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 16, shadowOffset: { width: 0, height: 4 }, elevation: 6 },
  webShadow: { boxShadow: '0 4px 20px rgba(0,0,0,0.12)' },
  pillWrap: { position: 'absolute', left: 16, right: 16, alignItems: 'center' },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: 420,
  },
  pillAction: { minHeight: 44, marginVertical: -12, paddingHorizontal: 4, justifyContent: 'center' },
  refreshing: { position: 'absolute' },
  key: { position: 'absolute', bottom: 12, alignItems: 'flex-start' },
  peek: { position: 'absolute', left: 12, right: 12, bottom: 12, alignItems: 'center' },
  results: { position: 'absolute', left: 0, right: 0, bottom: 0, alignItems: 'center' },
  resultCard: { flexGrow: 0, width: '100%', borderWidth: StyleSheet.hairlineWidth },
  resultNote: { paddingVertical: 14 },
});
