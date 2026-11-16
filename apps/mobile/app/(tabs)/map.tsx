import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { AccessibilityInfo, ActivityIndicator, Keyboard, Platform, StyleSheet, View } from 'react-native';
import {
  isApiError,
  useGraphAround,
  useGraphGroup,
  useGraphGroups,
  useThings,
  type GraphOut,
  type GroupsOut,
} from '@/src/api';
import { EmptyState, ErrorState, Header, IconButton, ObjectRow, Screen, SearchField, Segmented, Text } from '@/src/components/ui';
import { adjacency, focusOf, fullName, peekCounts } from '@/src/features/more/graph/focus';
import { MapCanvas } from '@/src/features/more/graph/MapCanvas';
import { NodeCard } from '@/src/features/more/graph/NodeCard';
import { PeekCard } from '@/src/features/more/graph/PeekCard';
import {
  cachedLayout,
  computeLayout,
  prepareGroups,
  prepareMap,
  type MapData,
  type Positions,
} from '@/src/features/more/graph/layout';
import { displayName, formatCount, haptics, isDay, openThing, useDebouncedValue, useReduceMotion } from '@/src/lib';
import { kvDelete, kvGet, kvSet } from '@/src/storage';
import { useTheme } from '@/src/theme';

type Mode = 'around' | 'overview' | 'group';

/** The last page the map was centred on, per device. */
const CENTRE_KEY = 'map.centre';
/** Room kept for the peek card before it has measured itself. */
const PEEK_GUESS = 150;
const FOOTER_SPACE = 56;

/**
 * Map (DESIGN.md 4.9). Big maps are never drawn whole:
 * - Around: the neighbourhood of one page (Me by default, or the last centre), re-centred by
 *   "Centre here", by search, or back to the previous centre.
 * - Overview: groups of closely joined pages; tap one to see its pages. Pinching far out of a
 *   map switches here.
 * Small things (talks, photos...) further out are collapsed into "+N" on their page.
 */
export default function MapScreen() {
  const t = useTheme();
  const reduceMotion = useReduceMotion();
  const [mode, setMode] = useState<Mode>('around');
  const [centre, setCentre] = useState<string | null>(null);
  /** The name of a centre picked but not drawn yet, so the bar can say where we are going. */
  const [centreName, setCentreName] = useState<string | null>(null);
  const [trail, setTrail] = useState<string[]>([]);
  const [groupId, setGroupId] = useState<string | null>(null);
  /** The full card (NodeCard) is open for this id. */
  const [picked, setPicked] = useState<string | null>(null);
  /** The focused bubble: highlighted on the map, with the peek card. */
  const [focusId, setFocusId] = useState<string | null>(null);
  const [peekH, setPeekH] = useState(0);
  const [text, setText] = useState('');
  const q = useDebouncedValue(text.trim(), 250);

  // The remembered centre loads once; until then nothing is fetched around a guess.
  const [stored, setStored] = useState<{ id: string | null } | null>(null);
  useEffect(() => {
    let alive = true;
    void kvGet<string>(CENTRE_KEY).then((id) => alive && setStored({ id: typeof id === 'string' ? id : null }));
    return () => {
      alive = false;
    };
  }, []);

  const groupsQ = useGraphGroups();
  const selfId = groupsQ.data?.self_id ?? null;
  // A centre that turned out to be merged or deleted (404) is skipped in favour of Me.
  const [dead, setDead] = useState<string | null>(null);
  const wanted = centre ?? stored?.id ?? null;
  const centreId = wanted && wanted !== dead ? wanted : stored && groupsQ.data ? selfId : null;
  const aroundQ = useGraphAround(mode === 'around' ? centreId : null);
  const groupQ = useGraphGroup(mode === 'group' ? groupId : null);

  const aroundGone = isApiError(aroundQ.error) && aroundQ.error.status === 404;
  if (aroundGone && centreId && centreId !== dead && centreId !== selfId) setDead(centreId);
  useEffect(() => {
    if (dead) void kvDelete(CENTRE_KEY);
  }, [dead]);

  const active = mode === 'overview' ? groupsQ : mode === 'group' ? groupQ : aroundQ;
  const space = mode === 'group' ? `group:${groupId}` : mode;
  const data = useMemo(() => toMap(mode, active.data), [mode, active.data]);
  const layoutKey = data ? `${space}#${data.signature}` : null;

  // Layout off the render path, in chunks. What is on screen stays until the next map is ready,
  // so the canvas can move from one map to the next.
  const [laid, setLaid] = useState<{ key: string; data: MapData; positions: Positions } | null>(null);
  const [layoutFailed, setLayoutFailed] = useState<string | null>(null);
  useEffect(() => {
    if (!data || !layoutKey || data.nodes.length === 0) return;
    if (laid?.key === layoutKey) return;
    const job = computeLayout(space, data);
    job.promise.then(
      (positions) => setLaid({ key: layoutKey, data, positions }),
      () => setLayoutFailed(layoutKey),
    );
    return job.cancel;
  }, [data, layoutKey, space, laid?.key]);
  const instant = data && layoutKey && laid?.key !== layoutKey ? cachedLayout(space, data) : null;
  const shown = useMemo(
    () => (instant && data && layoutKey ? { key: layoutKey, data, positions: instant } : laid),
    [instant, data, layoutKey, laid],
  );
  const settled = !!shown && shown.key === layoutKey;

  // Focus lives in what is drawn; a map that no longer has the focused page clears it.
  const adj = useMemo(() => (shown ? adjacency(shown.data) : null), [shown]);
  const focus = shown && adj && mode !== 'overview' ? focusOf(shown.data, adj, focusId) : null;
  const focusNode = shown && focus ? shown.data.nodes[focus.index] : null;

  const centreOn = useCallback(
    (id: string, name?: string) => {
      haptics.selection();
      setCentreName(name ?? null);
      if (mode === 'around' && centreId && centreId !== id) setTrail((x) => [...x.slice(-19), centreId]);
      setCentre(id);
      setMode('around');
      setFocusId(id);
      void kvSet(CENTRE_KEY, id);
    },
    [mode, centreId],
  );

  const back = () => {
    const prev = trail[trail.length - 1];
    if (!prev) return;
    haptics.selection();
    setTrail((x) => x.slice(0, -1));
    setCentreName(null);
    setCentre(prev);
    setFocusId(prev);
    void kvSet(CENTRE_KEY, prev);
  };

  const showMode = (next: 'around' | 'overview') => {
    if (next === mode) return;
    haptics.selection();
    setFocusId(null);
    setMode(next);
  };

  const onTapMap = (id: string | null) => {
    if (mode === 'overview') {
      // Only once the overview itself is drawn (not the map it is replacing).
      if (!id || !settled) return;
      haptics.selection();
      setGroupId(id);
      setFocusId(null);
      setMode('group');
      return;
    }
    if (id && id === focusId) {
      // A second tap on the focused bubble: centre there, or (already the centre) everything about it.
      if (mode === 'around' && id === centreId) setPicked(id);
      else centreOn(id, shown ? nameOf(shown.data, id) : undefined);
      return;
    }
    if (id !== focusId) haptics.selection();
    setFocusId(id);
    if (id && Platform.OS === 'ios' && shown) {
      const n = shown.data.nodes.find((x) => x.id === id);
      if (n) AccessibilityInfo.announceForAccessibility(`${fullName(n)} focused`);
    }
  };

  const onZoomOutFar = useCallback(() => {
    if (mode === 'overview' || !groupsQ.data?.groups.length) return;
    haptics.selection();
    setFocusId(null);
    setMode('overview');
  }, [mode, groupsQ.data]);

  // ---- search: any page becomes the new centre
  const search = useThings({ q, limit: 8 }, { enabled: q.length > 0 });
  const results = (search.data ?? []).filter((x) => !isDay(x.type));
  const searching = text.trim().length > 0;

  // ---- what the bar under the switch says
  const group = groupsQ.data?.groups.find((g) => g.id === groupId) ?? null;
  const centreNode =
    mode === 'around' && shown && settled ? shown.data.nodes.find((n) => n.id === centreId) ?? null : null;
  let context: ReactNode = null;
  if (mode === 'group') {
    context = (
      <ContextBar
        backLabel="Back to the overview"
        onBack={() => showMode('overview')}
        title={group?.label ?? 'Group'}
        detail={group ? `${formatCount(group.size)} pages` : undefined}
      />
    );
  } else if (mode === 'around') {
    context = (
      <ContextBar
        backLabel="Back to the previous centre"
        onBack={trail.length ? back : undefined}
        title={
          centreNode
            ? `Around ${centreNode.is_self ? 'you' : fullName(centreNode)}`
            : centreName
              ? `Around ${centreName}`
              : 'Around'
        }
        detail={
          centreNode && shown?.data.cut
            ? `closest ${formatCount(shown.data.nodes.length)} of ${formatCount(shown.data.total)}`
            : undefined
        }
      />
    );
  }

  // ---- body
  let body: ReactNode;
  const loadingFirst = !shown && (stored === null || active.isPending || (mode === 'around' && !centreId && groupsQ.isPending));
  if (active.isError && !active.data && !aroundGone) {
    body = <ErrorState error={active.error} onRetry={() => void active.refetch()} />;
  } else if (mode === 'around' && stored && groupsQ.data && !centreId) {
    // No page of my own and nothing remembered: the overview is the way in.
    body = groupsQ.data.groups.length ? (
      <EmptyState
        icon="git-network-outline"
        title="Pick a place to start"
        body="Search for a page above, or look at the overview."
        action={{ label: 'Show the overview', onPress: () => showMode('overview') }}
      />
    ) : (
      <EmptyState icon="git-network-outline" title="Your map is empty" body="Pages and lines appear here as you add notes." />
    );
  } else if (mode === 'overview' && groupsQ.data && groupsQ.data.groups.length === 0) {
    body = (
      <EmptyState
        icon="apps-outline"
        title="No groups yet"
        body="Groups appear as your map grows."
        action={selfId ? { label: 'Show the map around you', onPress: () => showMode('around') } : undefined}
      />
    );
  } else if (data && data.nodes.length === 0 && !active.isFetching) {
    body = <EmptyState icon="git-network-outline" title="Nothing to show here yet" />;
  } else if (layoutFailed && layoutFailed === layoutKey) {
    // Arranging the dots happens on the phone: nothing on the server failed.
    body = (
      <EmptyState
        icon="alert-circle-outline"
        title="Couldn't arrange the map."
        body="Try again, or open a smaller part of it."
        action={{ label: 'Try again', onPress: () => setLayoutFailed(null) }}
      />
    );
  } else if (!shown) {
    body = <Centered text={loadingFirst && !data ? 'Loading the map...' : 'Arranging...'} />;
  } else {
    const cut = mode !== 'overview' && settled && shown.data.cut;
    const footer =
      mode === 'overview'
        ? settled
          ? 'Tap a group to see its pages.'
          : null
        : cut
          ? mode === 'around'
            ? `Showing the closest ${formatCount(shown.data.nodes.length)} of ${formatCount(shown.data.total)}.`
            : `Showing ${formatCount(shown.data.nodes.length)} of ${formatCount(shown.data.total)} in this group.`
          : null;
    body = (
      <>
        <MapCanvas
          data={shown.data}
          positions={shown.positions}
          bottomInset={focusNode ? (peekH || PEEK_GUESS) + 20 : footer ? FOOTER_SPACE : 0}
          focusId={focusNode ? focusNode.id : null}
          onTap={onTapMap}
          reduceMotion={reduceMotion}
          onZoomOutFar={mode === 'overview' ? undefined : onZoomOutFar}
        />
        {focusNode && focus ? (
          <View style={styles.peek} pointerEvents="box-none">
            <PeekCard
              node={focusNode}
              counts={peekCounts(shown.data, focus) + (focusNode.hidden ? ` · ${focusNode.hidden} more not shown` : '')}
              reduceMotion={reduceMotion}
              onLayout={(e) => setPeekH(Math.round(e.nativeEvent.layout.height))}
              onSeeAll={() => setPicked(focusNode.id)}
              onOpen={() => openThing({ id: focusNode.id, type: focusNode.type })}
              onCentre={mode === 'around' && focusNode.id === centreId ? undefined : () => centreOn(focusNode.id, fullName(focusNode))}
              onClose={() => setFocusId(null)}
            />
          </View>
        ) : footer ? (
          <View style={styles.footer} pointerEvents="none">
            <View
              style={[styles.pill, { backgroundColor: t.colors.surface, borderColor: t.colors.border, borderRadius: t.radii.pill }]}
              accessibilityLiveRegion="polite"
            >
              <Text variant="footnote" tone="muted" style={styles.center}>
                {footer}
              </Text>
            </View>
          </View>
        ) : null}
      </>
    );
  }

  const busy = !!shown && (active.isFetching || !settled);

  return (
    <Screen>
      <Header title="Map" style={{ paddingBottom: t.spacing.xs }} />
      <View style={{ gap: t.spacing.sm }}>
        <SearchField
          value={text}
          onChangeText={setText}
          placeholder="Find a page to centre on"
          onSubmitEditing={() => {
            if (results[0]) {
              centreOn(results[0].id, displayName(results[0]));
              setText('');
            }
          }}
        />
        <Segmented
          options={[
            { value: 'around', label: 'Around' },
            { value: 'overview', label: 'Overview' },
          ]}
          value={mode === 'around' ? 'around' : 'overview'}
          onChange={showMode}
        />
        {context}
      </View>
      <View
        style={[
          styles.canvas,
          { marginHorizontal: -t.spacing.gutter, marginTop: t.spacing.sm, borderTopColor: t.colors.border, borderTopWidth: t.sizes.hairline },
        ]}
      >
        {body}
        {busy ? (
          <View style={styles.refreshing} pointerEvents="none">
            <ActivityIndicator size="small" color={t.colors.textFaint} accessibilityLabel="Updating the map" />
          </View>
        ) : null}
        {searching ? (
          <View
            style={[
              styles.results,
              { backgroundColor: t.colors.surface, borderColor: t.colors.border, borderRadius: t.radii.lg, paddingHorizontal: t.spacing.md },
            ]}
          >
            {search.isPending || q !== text.trim() ? (
              <Text variant="subhead" tone="muted" style={styles.resultNote}>
                Searching...
              </Text>
            ) : results.length === 0 ? (
              <Text variant="subhead" tone="muted" style={styles.resultNote}>
                No pages match “{text.trim()}”.
              </Text>
            ) : (
              results.map((r, i) => (
                <ObjectRow
                  key={r.id}
                  thing={r}
                  separator={i < results.length - 1}
                  onPress={() => {
                    Keyboard.dismiss();
                    setText('');
                    centreOn(r.id, displayName(r));
                  }}
                />
              ))
            )}
          </View>
        ) : null}
      </View>
      <NodeCard id={picked} onClose={() => setPicked(null)} />
    </Screen>
  );
}

function nameOf(data: MapData, id: string): string | undefined {
  const n = data.nodes.find((x) => x.id === id);
  return n ? fullName(n) : undefined;
}

/** Turn whatever the current view fetched into something to draw. */
function toMap(mode: Mode, out: GraphOut | GroupsOut | undefined): MapData | null {
  if (!out) return null;
  if (mode === 'overview') return 'groups' in out ? prepareGroups(out) : null;
  return 'nodes' in out ? prepareMap(out) : null;
}

function ContextBar({ title, detail, onBack, backLabel }: { title: string; detail?: string; onBack?: () => void; backLabel: string }) {
  const t = useTheme();
  return (
    <View style={[styles.contextBar, { gap: t.spacing.xs }]}>
      {onBack ? (
        <IconButton icon="chevron-back" accessibilityLabel={backLabel} onPress={onBack} style={styles.backBtn} />
      ) : null}
      <Text variant="subhead" numberOfLines={1} style={styles.grow} accessibilityRole="header">
        {title}
        {detail ? <Text variant="subhead" tone="muted">{`  ·  ${detail}`}</Text> : null}
      </Text>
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
  canvas: { flex: 1 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10 },
  footer: { position: 'absolute', left: 16, right: 72, bottom: 12, alignItems: 'center' },
  pill: { paddingHorizontal: 14, paddingVertical: 8, borderWidth: StyleSheet.hairlineWidth, maxWidth: 420 },
  center: { textAlign: 'center' },
  refreshing: { position: 'absolute', top: 10, right: 16 },
  peek: { position: 'absolute', left: 12, right: 12, bottom: 12, alignItems: 'center' },
  results: {
    position: 'absolute',
    top: 8,
    left: 12,
    right: 12,
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: 560,
    alignSelf: 'center',
  },
  resultNote: { paddingVertical: 14 },
  contextBar: { flexDirection: 'row', alignItems: 'center', minHeight: 32 },
  backBtn: { marginLeft: -12, marginVertical: -6 },
  grow: { flex: 1 },
});
