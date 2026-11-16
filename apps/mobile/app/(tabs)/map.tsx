import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { AccessibilityInfo, ActivityIndicator, Platform, StyleSheet, View } from 'react-native';
import { GRAPH_LIMIT, useGraph } from '@/src/api';
import {
  EmptyState,
  ErrorState,
  FilterChip,
  FilterChips,
  Header,
  IconButton,
  Screen,
  TagChip,
  Text,
} from '@/src/components/ui';
import { adjacency, focusOf, fullName, peekCounts } from '@/src/features/more/graph/focus';
import { MapCanvas } from '@/src/features/more/graph/MapCanvas';
import { NodeCard } from '@/src/features/more/graph/NodeCard';
import { PeekCard } from '@/src/features/more/graph/PeekCard';
import { TagSheet } from '@/src/features/more/graph/TagSheet';
import { cachedLayout, computeLayout, MAP_CAP, prepareMap, type Positions } from '@/src/features/more/graph/layout';
import { formatCount, haptics, openThing, useReduceMotion } from '@/src/lib';
import { useTheme } from '@/src/theme';

/** DESIGN.md 4.9: type chips, in this order. */
const TYPE_OPTIONS = [
  { value: 'person', label: 'People' },
  { value: 'company', label: 'Companies' },
  { value: 'idea', label: 'Ideas' },
  { value: 'event', label: 'Events' },
  { value: 'talk', label: 'Talks' },
  { value: 'place', label: 'Places' },
  { value: 'photo', label: 'Photos' },
  { value: 'pdf', label: 'PDFs' },
  { value: 'opinion', label: 'Opinions' },
];

const FOOTER_SPACE = 56;
/** Room kept for the peek card before it has measured itself. */
const PEEK_GUESS = 170;

/** Map (DESIGN.md 4.9): the whole map, filtered by type (any) and tags (all). */
export default function MapScreen() {
  const t = useTheme();
  const [types, setTypes] = useState<string[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [sheetOpen, setSheetOpen] = useState(false);
  /** The full card (NodeCard) is open for this id. */
  const [picked, setPicked] = useState<string | null>(null);
  /** The focused bubble: highlighted on the map, with the peek card. */
  const [focusId, setFocusId] = useState<string | null>(null);
  const [peekH, setPeekH] = useState(0);
  const reduceMotion = useReduceMotion();
  const filtered = types.length > 0 || tags.length > 0;

  const graph = useGraph({ types, tags, limit: GRAPH_LIMIT });
  const data = useMemo(() => (graph.data ? prepareMap(graph.data, GRAPH_LIMIT) : null), [graph.data]);
  const filterKey = `${[...types].sort().join(',')}|${[...tags].sort().join(',')}`;
  const layoutKey = data ? `${filterKey}#${data.signature}` : null;

  // Layout off the render path, in chunks; cached per filter combination for the session.
  const [laid, setLaid] = useState<{ key: string; positions: Positions } | null>(null);
  const [layoutFailed, setLayoutFailed] = useState<string | null>(null);
  useEffect(() => {
    if (!data || !layoutKey || data.nodes.length === 0) return;
    if (laid?.key === layoutKey) return;
    const job = computeLayout(filterKey, data);
    job.promise.then(
      (positions) => setLaid({ key: layoutKey, positions }),
      () => setLayoutFailed(layoutKey),
    );
    return job.cancel;
  }, [data, layoutKey, filterKey, laid?.key]);
  // Focus follows the data: a filter that hides the focused bubble clears it.
  const adj = useMemo(() => (data ? adjacency(data) : null), [data]);
  const focus = data && adj ? focusOf(data, adj, focusId) : null;
  const focusNode = data && focus ? data.nodes[focus.index] : null;

  const onTapMap = (id: string | null) => {
    if (id && id === focusId) {
      // A second tap on the focused bubble opens everything about it.
      setPicked(id);
      return;
    }
    if (id !== focusId) haptics.selection();
    setFocusId(id);
    if (id && Platform.OS === 'ios' && data) {
      const n = data.nodes.find((x) => x.id === id);
      if (n) AccessibilityInfo.announceForAccessibility(`${fullName(n)} focused`);
    }
  };

  const instant = data && layoutKey && laid?.key !== layoutKey ? cachedLayout(filterKey, data) : null;
  const positions = laid?.key === layoutKey ? laid.positions : instant;

  const clear = () => {
    haptics.selection();
    setTypes([]);
    setTags([]);
  };

  const filterBar = (
    <FilterChips
      options={TYPE_OPTIONS}
      value={types}
      multi
      onChange={(v) => setTypes(v as string[])}
      trailing={
        <>
          {tags.map((tag) => (
            <TagChip key={tag} name={tag} selected onRemove={() => setTags((x) => x.filter((y) => y !== tag))} />
          ))}
          <FilterChip label="+ Tag" onPress={() => setSheetOpen(true)} />
          {filtered ? <FilterChip label="Clear" onPress={clear} /> : null}
        </>
      }
    />
  );

  let body: ReactNode;
  if (graph.isPending) {
    body = <Centered text="Loading the map..." />;
  } else if (graph.isError && !graph.data) {
    body = <ErrorState error={graph.error} onRetry={() => void graph.refetch()} />;
  } else if (!data || data.nodes.length === 0) {
    body = filtered ? (
      <EmptyState
        icon="funnel-outline"
        title="Nothing matches these filters."
        action={{ label: 'Clear filters', onPress: clear }}
      />
    ) : (
      <EmptyState icon="git-network-outline" title="Your map is empty" body="Pages and lines appear here as you add notes." />
    );
  } else if (layoutFailed === layoutKey) {
    // Arranging the dots happens on the phone: nothing on the server failed.
    body = (
      <EmptyState
        icon="alert-circle-outline"
        title="Couldn't arrange the map."
        body="Try again, or add a filter to show fewer pages."
        action={{ label: 'Try again', onPress: () => setLayoutFailed(null) }}
      />
    );
  } else if (!positions) {
    body = <Centered text="Arranging..." />;
  } else {
    body = (
      <>
        <MapCanvas
          data={data}
          positions={positions}
          bottomInset={focusNode ? (peekH || PEEK_GUESS) + 20 : data.capped ? FOOTER_SPACE : 0}
          focusId={focusNode ? focusNode.id : null}
          onTap={onTapMap}
          reduceMotion={reduceMotion}
        />
        {focusNode && focus ? (
          <View style={styles.peek} pointerEvents="box-none">
            <PeekCard
              node={focusNode}
              counts={peekCounts(data, focus)}
              reduceMotion={reduceMotion}
              onLayout={(e) => setPeekH(Math.round(e.nativeEvent.layout.height))}
              onSeeAll={() => setPicked(focusNode.id)}
              onOpen={() => openThing({ id: focusNode.id, type: focusNode.type })}
              onClose={() => setFocusId(null)}
            />
          </View>
        ) : data.capped ? (
          <View style={styles.footer} pointerEvents="none">
            <View
              style={[styles.pill, { backgroundColor: t.colors.surface, borderColor: t.colors.border, borderRadius: t.radii.pill }]}
              accessibilityLiveRegion="polite"
            >
              <Text variant="footnote" tone="muted" style={styles.center}>
                Showing {formatCount(MAP_CAP)} of {data.serverCut ? `more than ${formatCount(GRAPH_LIMIT)}` : formatCount(data.total)}.
                Add a filter to see the rest.
              </Text>
            </View>
          </View>
        ) : null}
      </>
    );
  }

  return (
    <Screen>
      <Header
        title="Map"
        style={{ paddingBottom: t.spacing.xs }}
        right={
          <IconButton
            icon="funnel-outline"
            badge={filtered}
            accessibilityLabel={filtered ? 'Filter by tag, filters are on' : 'Filter by tag'}
            onPress={() => setSheetOpen(true)}
          />
        }
      />
      {filterBar}
      <View
        style={[
          styles.canvas,
          { marginHorizontal: -t.spacing.gutter, marginTop: t.spacing.sm, borderTopColor: t.colors.border, borderTopWidth: t.sizes.hairline },
        ]}
      >
        {body}
        {graph.isFetching && !graph.isPending && positions ? (
          <View style={styles.refreshing} pointerEvents="none">
            <ActivityIndicator size="small" color={t.colors.textFaint} accessibilityLabel="Updating the map" />
          </View>
        ) : null}
      </View>
      <NodeCard id={picked} onClose={() => setPicked(null)} />
      <TagSheet
        visible={sheetOpen}
        selected={tags}
        onClose={() => setSheetOpen(false)}
        onDone={(next) => {
          setSheetOpen(false);
          setTags(next);
        }}
      />
    </Screen>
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
  canvas: { flex: 1 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10 },
  footer: { position: 'absolute', left: 16, right: 72, bottom: 12, alignItems: 'center' },
  pill: { paddingHorizontal: 14, paddingVertical: 8, borderWidth: StyleSheet.hairlineWidth, maxWidth: 420 },
  center: { textAlign: 'center' },
  refreshing: { position: 'absolute', top: 10, right: 16 },
  peek: { position: 'absolute', left: 12, right: 12, bottom: 12, alignItems: 'center' },
});
