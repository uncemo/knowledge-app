import { useEffect, useRef, useState } from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { keys, useSuggestFromThing } from '@/src/api/hooks';
import type { SuggestionOut, SuggestMode } from '@/src/api/types';
import { Banner, Button, SuggestionCard, Text } from '@/src/components/ui';
import { AI_OFF_TEXT } from '@/src/lib/aiStatus';
import { toAppError } from '@/src/lib/errors';
import { useReduceMotion } from '@/src/lib/motion';
import { openSuggestions, tellAgent } from '@/src/lib/nav';
import { useTheme } from '@/src/theme';

type Result =
  | { kind: 'none' }
  | { kind: 'found'; items: SuggestionOut[] }
  | { kind: 'nothing' }
  | { kind: 'aiOff' }
  | { kind: 'error'; text: string };

const NOTHING_SHOW_MS = 4000;

export type ShortcutsProps = {
  thingId: string;
  /** The page's stored name (sent to the agent as is, so it finds the right page). */
  name: string;
  /** The Assistant's page: no suggest shortcuts. */
  hideSuggest?: boolean;
};

/**
 * "Tell the agent", "Ideas from this", "Who's relevant" (DESIGN.md 4.5) and the inline block
 * with what came back. Nothing here edits the page: suggestions are decided in their cards.
 */
export function Shortcuts({ thingId, name, hideSuggest }: ShortcutsProps) {
  const t = useTheme();
  const qc = useQueryClient();
  const reduce = useReduceMotion();
  const suggest = useSuggestFromThing(thingId);
  const [running, setRunning] = useState<SuggestMode | null>(null);
  const [result, setResult] = useState<Result>({ kind: 'none' });
  const [fade] = useState(() => new Animated.Value(1));
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // "Nothing new right now." fades after 4 s.
  useEffect(() => {
    if (result.kind !== 'nothing') return;
    fade.setValue(1);
    const timer = setTimeout(() => {
      Animated.timing(fade, { toValue: 0, duration: reduce ? 150 : 220, useNativeDriver: true }).start(() => {
        if (alive.current) setResult((r) => (r.kind === 'nothing' ? { kind: 'none' } : r));
      });
    }, NOTHING_SHOW_MS);
    return () => clearTimeout(timer);
  }, [result.kind, fade, reduce]);

  const run = async (mode: SuggestMode) => {
    if (running) return;
    setRunning(mode);
    setResult({ kind: 'none' });
    try {
      const items = await suggest.mutateAsync(mode);
      if (!alive.current) return;
      setResult(items.length ? { kind: 'found', items } : { kind: 'nothing' });
    } catch (err) {
      if (!alive.current) return;
      const e = toAppError(err);
      if (e.kind === 'aiOff') setResult({ kind: 'aiOff' });
      else if (e.kind === 'notFound') {
        // The page was merged or deleted meanwhile: the refetch shows the 404 state.
        void qc.invalidateQueries({ queryKey: keys.thing(thingId) });
      } else if (e.kind === 'offline') setResult({ kind: 'error', text: "Can't reach your server. Try again in a moment." });
      else setResult({ kind: 'error', text: 'The server had a problem. Try again in a moment.' });
    } finally {
      if (alive.current) setRunning(null);
    }
  };

  const drop = (s: SuggestionOut) =>
    setResult((r) => {
      if (r.kind !== 'found') return r;
      const items = r.items.filter((x) => x.id !== s.id);
      return items.length ? { kind: 'found', items } : { kind: 'none' };
    });

  return (
    <View style={{ marginTop: t.spacing.lg }}>
      <View style={styles.row}>
        <Button
          label="Tell the agent"
          icon="chatbubble-outline"
          variant="secondary"
          size="sm"
          onPress={() => tellAgent(name)}
          disabled={!!running}
          accessibilityHint="Opens Home with the box ready to write about this page"
        />
        {hideSuggest ? null : (
          <>
            <Button
              label={running === 'ideas' ? 'Thinking...' : 'Ideas from this'}
              icon="bulb-outline"
              variant="secondary"
              size="sm"
              loading={running === 'ideas'}
              disabled={!!running && running !== 'ideas'}
              onPress={() => void run('ideas')}
            />
            <Button
              label={running === 'people' ? 'Thinking...' : "Who's relevant"}
              icon="people-outline"
              variant="secondary"
              size="sm"
              loading={running === 'people'}
              disabled={!!running && running !== 'people'}
              onPress={() => void run('people')}
            />
          </>
        )}
      </View>

      {result.kind === 'found' ? (
        <View style={{ marginTop: t.spacing.lg, gap: t.spacing.md }} accessibilityLiveRegion="polite">
          <Text variant="headline" accessibilityRole="header">
            New suggestions
          </Text>
          {result.items.map((s) => (
            <SuggestionCard key={s.id} suggestion={s} showSave onDecided={drop} />
          ))}
          <Button
            label="All suggestions"
            variant="plain"
            size="sm"
            icon="sparkles-outline"
            onPress={() => openSuggestions()}
            accessibilityHint="Opens the Suggestions tab"
          />
        </View>
      ) : null}
      {result.kind === 'nothing' ? (
        <Animated.View style={{ opacity: fade, marginTop: t.spacing.md }} accessibilityLiveRegion="polite">
          <Text variant="subhead" tone="muted">
            Nothing new right now.
          </Text>
        </Animated.View>
      ) : null}
      {result.kind === 'aiOff' ? <Banner tone="warning" text={AI_OFF_TEXT} style={{ marginTop: t.spacing.md }} /> : null}
      {result.kind === 'error' ? (
        <Text variant="subhead" tone="danger" style={{ marginTop: t.spacing.md }} accessibilityLiveRegion="polite">
          {result.text}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
