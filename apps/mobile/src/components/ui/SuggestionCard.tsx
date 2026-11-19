import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, LayoutAnimation, Platform, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/src/api/endpoints';
import { useDecideSuggestion, invalidateSuggestions, type Decision } from '@/src/api/hooks';
import type { SuggestionOut, ThingRef } from '@/src/api/types';
import { formatTime } from '@/src/lib/dates';
import { toAppError } from '@/src/lib/errors';
import { haptics } from '@/src/lib/haptics';
import { suggestionKindOf } from '@/src/lib/kinds';
import { useReduceMotion } from '@/src/lib/motion';
import { openThing } from '@/src/lib/nav';
import { displayName } from '@/src/lib/text';
import { useTheme } from '@/src/theme';
import { Button } from './Button';
import { ThingChip } from './Chips';
import { ConfirmBar } from './ConfirmBar';
import { Icon } from './Icon';
import { Text } from './Text';
import { useToast } from './Toast';

export type SuggestionCardProps = {
  suggestion: SuggestionOut;
  /** Show Save (the New tab only). */
  showSave?: boolean;
  /** Called after the card has shown its result and collapsed. */
  onDecided?: (s: SuggestionOut, decision: Decision) => void;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

type Phase =
  | { name: 'idle' }
  | { name: 'confirm' }
  | { name: 'busy'; decision: Decision }
  | { name: 'done'; text: string; ideaId?: string | null };

const CONFIRM_TIMEOUT = 6000;
const DONE_SHOW = 1000;
const IDEA_DONE_SHOW = 4000;
/** With VoiceOver on, timed steps wait longer so there is time to reach them. */
const SCREEN_READER_WAIT = 30_000;
const AI_OFF_ACCEPT = "The assistant isn't set up on your server yet, so this can't be accepted now.";

/** "Accept merges {goes} into {stays}..." (DESIGN.md 4.10, exact copy). */
export function consequenceText(s: SuggestionOut): string {
  const n = (r?: ThingRef) => (r ? displayName(r) : 'this page');
  switch (s.kind) {
    case 'idea':
      return 'Accept adds this idea as a page, joined to what it draws on.';
    case 'link':
      return `Accept draws this line between ${n(s.things[0])} and ${n(s.things[1])}.`;
    case 'duplicate':
      return `Accept merges ${n(s.things[0])} into ${n(s.things[1])}. Nothing on either page is lost.`;
    case 'delete':
      return `Accept deletes ${n(s.things[0])} and its notes and lines. This can't be undone.`;
    default:
      return '';
  }
}

/**
 * One suggestion and its decisions. All of DESIGN.md 4.10 lives here: two taps for Merge/Delete,
 * locked while a request runs, result shown only after the server confirms (no optimistic removal),
 * 409 / 404 / 503 handling, and the collapse.
 */
export function SuggestionCard({ suggestion: s, showSave, onDecided, style, testID }: SuggestionCardProps) {
  const t = useTheme();
  const qc = useQueryClient();
  const toast = useToast();
  const reduce = useReduceMotion();
  const screenReader = useScreenReader();
  const decide = useDecideSuggestion();
  const [phase, setPhase] = useState<Phase>({ name: 'idle' });
  const [error, setError] = useState<string | null>(null);
  const [acceptHidden, setAcceptHidden] = useState(false);
  const [gone, setGone] = useState(false);
  const opacity = useState(() => new Animated.Value(1))[0];
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  const later = (fn: () => void, ms: number) => timers.current.push(setTimeout(fn, ms));

  // Cancel or 6 s of no action (30 s with VoiceOver) restores the row.
  useEffect(() => {
    if (phase.name !== 'confirm') return;
    const timer = setTimeout(() => setPhase({ name: 'idle' }), screenReader ? SCREEN_READER_WAIT : CONFIRM_TIMEOUT);
    return () => clearTimeout(timer);
  }, [phase.name, screenReader]);

  const destructive = s.kind === 'duplicate' || s.kind === 'delete';
  const k = suggestionKindOf(s.kind);
  const busy = phase.name === 'busy';

  const collapse = (decision: Decision, after: number) => {
    later(() => {
      Animated.timing(opacity, { toValue: 0, duration: 200, useNativeDriver: true }).start(() => {
        if (!reduce && Platform.OS !== 'web') LayoutAnimation.configureNext(LayoutAnimation.create(200, 'easeOut', 'opacity'));
        setGone(true);
        void invalidateSuggestions(qc);
        onDecided?.(s, decision);
      });
    }, after);
  };

  const run = async (decision: Decision) => {
    if (busy || phase.name === 'done') return;
    haptics.impactLight();
    setError(null);
    setPhase({ name: 'busy', decision });
    try {
      await decide.mutateAsync({ id: s.id, decision });
    } catch (err) {
      const e = toAppError(err);
      setPhase({ name: 'idle' });
      if (e.kind === 'notFound') {
        toast.show('Already decided.');
        setGone(true);
        void invalidateSuggestions(qc);
        onDecided?.(s, decision);
        return;
      }
      if (e.kind === 'conflict') {
        setError(e.message);
        setAcceptHidden(true);
        return;
      }
      if (e.kind === 'aiOff' && decision === 'accept') {
        setError(AI_OFF_ACCEPT);
        return;
      }
      if (e.kind === 'offline') {
        setError("Can't reach your server. Try again.");
        return;
      }
      setError(e.message);
      return;
    }

    if (decision === 'accept') haptics.success();
    if (decision === 'dismiss') {
      setPhase({ name: 'done', text: 'Dismissed.' });
      collapse(decision, DONE_SHOW);
      return;
    }
    if (decision === 'save') {
      setPhase({ name: 'done', text: 'Saved.' });
      collapse(decision, DONE_SHOW);
      return;
    }
    if (s.kind === 'idea') {
      let ideaId: string | null = null;
      try {
        // Only an exact name match: a near match could be another idea, and "Open page" must
        // never open the wrong page. No match: no link.
        const found = await api.things({ type: 'idea', q: s.title, limit: 50 });
        const exact = found.find((f) => f.name.trim().toLowerCase() === s.title.trim().toLowerCase());
        ideaId = exact?.id ?? null;
      } catch {
        ideaId = null;
      }
      setPhase({ name: 'done', text: 'Added.', ideaId });
      collapse(decision, ideaId ? (screenReader ? SCREEN_READER_WAIT : IDEA_DONE_SHOW) : DONE_SHOW);
      return;
    }
    const text = s.kind === 'duplicate' ? 'Merged.' : s.kind === 'delete' ? 'Deleted.' : 'Accepted.';
    setPhase({ name: 'done', text });
    collapse(decision, DONE_SHOW);
  };

  if (gone) return null;

  const cardStyle = [
    styles.card,
    {
      backgroundColor: t.colors.surface,
      borderColor: t.colors.border,
      borderRadius: t.radii.md,
      padding: t.spacing.lg,
      opacity,
    },
    style,
  ];

  if (phase.name === 'done') {
    return (
      <Animated.View style={[cardStyle, styles.doneRow]} testID={testID} accessibilityLiveRegion="polite">
        <Icon name="checkmark-circle" size={18} color={t.colors.success} />
        <Text variant="callout">{phase.text}</Text>
        {phase.ideaId ? (
          <Pressable
            onPress={() => openThing({ id: phase.ideaId!, type: 'idea' })}
            accessibilityRole="link"
            accessibilityLabel="Open the new idea's page"
            hitSlop={12}
          >
            <Text variant="callout" tone="accent">
              Open page
            </Text>
          </Pressable>
        ) : null}
      </Animated.View>
    );
  }

  const linkParts = s.kind === 'link' ? s.title.split(/\s*(?:→|->)\s*/) : null;
  const linkTitle =
    linkParts && linkParts.length === 3 && s.things.length >= 2 ? (
      <View style={styles.linkTitle}>
        <ThingChip thing={s.things[0]} />
        <Text variant="headline" tone="muted">
          →
        </Text>
        <Text variant="headline">{linkParts[1]}</Text>
        <Text variant="headline" tone="muted">
          →
        </Text>
        <ThingChip thing={s.things[1]} />
      </View>
    ) : null;

  return (
    <Animated.View style={cardStyle} testID={testID}>
      <View style={styles.top}>
        <View style={styles.kind}>
          <Icon name={k.icon} size={16} color={destructive ? t.colors.danger : t.colors.accent} />
          <Text variant="footnote" tone="muted" style={styles.bold}>
            {k.label}
          </Text>
        </View>
        {s.created_at ? (
          <Text variant="footnote" tone="faint">
            {formatTime(s.created_at)}
          </Text>
        ) : null}
      </View>

      {linkTitle ?? (
        <Text variant="headline" accessibilityRole="header">
          {s.title.replace(/\s*->\s*/g, ' → ')}
        </Text>
      )}

      {s.body ? (
        <Text variant="subhead" tone="muted">
          {s.body}
        </Text>
      ) : null}

      {s.things.length && s.kind !== 'link' ? (
        <View style={styles.based}>
          <Text variant="footnote" tone="muted">
            {s.kind === 'idea' ? 'Based on' : s.kind === 'duplicate' ? 'Pages' : 'Page'}
          </Text>
          {s.things.map((th) => (
            <ThingChip key={th.id} thing={th} />
          ))}
        </View>
      ) : null}

      <Text variant="footnote" tone="muted">
        {consequenceText(s)}
      </Text>

      {error ? (
        <Text variant="subhead" tone="danger" accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}

      {phase.name === 'confirm' ? (
        <ConfirmBar
          destructive
          question={s.kind === 'duplicate' ? 'Merge these two pages?' : 'Delete this page?'}
          confirmLabel={s.kind === 'duplicate' ? 'Yes, merge' : 'Yes, delete'}
          cancelLabel="Cancel"
          onConfirm={() => run('accept')}
          onCancel={() => setPhase({ name: 'idle' })}
        />
      ) : (
        <View style={styles.buttons}>
          {destructive ? (
            <>
              {acceptHidden ? null : (
                <Button
                  label={s.kind === 'duplicate' ? 'Merge' : 'Delete'}
                  variant="danger"
                  size="sm"
                  disabled={busy}
                  loading={busy && phase.decision === 'accept'}
                  onPress={() => {
                    haptics.impactLight();
                    setPhase({ name: 'confirm' });
                  }}
                />
              )}
              <Button
                label={s.kind === 'duplicate' ? 'Not the same' : 'Keep it'}
                variant="plain"
                size="sm"
                disabled={busy}
                loading={busy && phase.decision === 'dismiss'}
                onPress={() => run('dismiss')}
              />
            </>
          ) : (
            <>
              {acceptHidden ? null : (
                <Button
                  label="Accept"
                  variant="primary"
                  size="sm"
                  disabled={busy}
                  loading={busy && phase.decision === 'accept'}
                  onPress={() => run('accept')}
                />
              )}
              {showSave ? (
                <Button
                  label="Save"
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  loading={busy && phase.decision === 'save'}
                  onPress={() => run('save')}
                />
              ) : null}
              <Button
                label="Dismiss"
                variant="plain"
                size="sm"
                disabled={busy}
                loading={busy && phase.decision === 'dismiss'}
                onPress={() => run('dismiss')}
              />
            </>
          )}
        </View>
      )}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: StyleSheet.hairlineWidth, gap: 10 },
  doneRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  top: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  kind: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  bold: { fontWeight: '600' },
  linkTitle: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  based: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  buttons: { flexDirection: 'row', gap: 8, flexWrap: 'wrap', marginTop: 2 },
});

/** True while VoiceOver (or TalkBack) is on. */
function useScreenReader(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isScreenReaderEnabled()
      .then((v) => alive && setOn(v))
      .catch(() => {});
    const sub = AccessibilityInfo.addEventListener('screenReaderChanged', setOn);
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);
  return on;
}
