import { useEffect, useMemo, useState } from 'react';
import { Animated, Pressable, StyleSheet, View } from 'react-native';
import type { AskOut } from '@/src/api';
import { Button, Card, ChipRow, CitedSegments, Dots, Icon, OwnerBubble, SourceChip, Text, ThingChip } from '@/src/components/ui';
import { hostOf, openUrl, parseCitations, useReduceMotion, withoutDays } from '@/src/lib';
import { useTheme } from '@/src/theme';
import type { AskTurn } from './askSession';

const STILL_WORKING_MS = 10_000;
const MAX_THINGS = 8;

/** One question and its answer (DESIGN.md 4.8). */
export function AskTurnCard({ turn, onRetry }: { turn: AskTurn; onRetry?: () => void }) {
  const t = useTheme();
  const reduce = useReduceMotion();
  const [anim] = useState(() => new Animated.Value(0));
  useEffect(() => {
    Animated.timing(anim, { toValue: 1, duration: t.motion.normal, useNativeDriver: true }).start();
  }, [anim, t.motion.normal]);
  const rise = reduce ? 0 : anim.interpolate({ inputRange: [0, 1], outputRange: [t.motion.rise, 0] });

  return (
    <Animated.View style={{ opacity: anim, transform: [{ translateY: rise }] }}>
      <Card style={{ gap: t.spacing.md }}>
      <OwnerBubble
        text={turn.question}
        accessibilityLabel={`You asked: ${turn.question}`}
        footer={
          turn.web ? (
            <View style={styles.webTag}>
              <Icon name="globe-outline" size={12} color={t.colors.textMuted} />
              <Text variant="caption" tone="muted">
                Web search on
              </Text>
            </View>
          ) : null
        }
      />
      {turn.status === 'waiting' ? <Waiting startedAt={turn.startedAt} /> : null}
      {turn.status === 'failed' ? (
        <View style={styles.failedWrap}>
          <View style={styles.failed} accessibilityLiveRegion="polite">
            <Icon name="alert-circle-outline" size={18} color={t.colors.danger} />
            <Text variant="subhead" tone="danger" style={styles.flex}>
              {turn.message}
            </Text>
          </View>
          {onRetry ? <Button label="Try again" icon="refresh" variant="secondary" size="sm" onPress={onRetry} /> : null}
        </View>
      ) : null}
      {turn.status === 'answered' ? <Answer out={turn.out} /> : null}
      </Card>
    </Animated.View>
  );
}

function Waiting({ startedAt }: { startedAt: number }) {
  const t = useTheme();
  const [slow, setSlow] = useState(() => Date.now() - startedAt >= STILL_WORKING_MS);
  useEffect(() => {
    if (slow) return;
    const timer = setTimeout(() => setSlow(true), Math.max(0, STILL_WORKING_MS - (Date.now() - startedAt)));
    return () => clearTimeout(timer);
  }, [slow, startedAt]);
  return (
    <View style={styles.waiting} accessibilityLiveRegion="polite" accessibilityLabel={slow ? 'Still working' : 'Thinking'}>
      <Text variant="subhead" tone="muted">
        {slow ? 'Still working' : 'Thinking'}
      </Text>
      <Dots color={t.colors.textMuted} />
    </View>
  );
}

function Answer({ out }: { out: AskOut }) {
  const t = useTheme();
  const parsed = useMemo(() => parseCitations(out.answer, out.sources), [out.answer, out.sources]);
  const things = withoutDays(out.things);
  const shownThings = things.slice(0, MAX_THINGS);
  const moreThings = things.length - shownThings.length;
  const hasWebText = !!parsed.web && parsed.web.length > 0;
  const hasWeb = hasWebText || out.web_sources.length > 0;

  return (
    <View style={styles.answer}>
      {parsed.main.length ? <CitedSegments segments={parsed.main} /> : null}

      {hasWeb ? (
        <View style={[styles.webBlock, { backgroundColor: t.colors.surfaceAlt, borderRadius: t.radii.md, padding: t.spacing.md }]}>
          <View style={styles.blockTitle}>
            <Icon name="globe-outline" size={16} color={t.colors.textMuted} />
            <Text variant="footnote" tone="muted" style={styles.bold} accessibilityRole="header">
              From the web
            </Text>
          </View>
          {hasWebText ? <CitedSegments segments={parsed.web!} /> : null}
          {out.web_sources.length ? (
            <View style={hasWebText ? { marginTop: t.spacing.xs } : null}>
              {out.web_sources.map((w, i) => (
                <Pressable
                  key={`${w.url}-${i}`}
                  onPress={() => openUrl(w.url)}
                  accessibilityRole="link"
                  accessibilityLabel={`${w.title || hostOf(w.url)}, ${hostOf(w.url)}. Opens in the browser.`}
                  style={({ pressed }) => [
                    styles.webRow,
                    i > 0 ? { borderTopWidth: t.sizes.hairline, borderTopColor: t.colors.border } : null,
                    pressed ? { opacity: 0.6 } : null,
                  ]}
                >
                  <View style={styles.flex}>
                    <Text variant="callout" tone="accent" numberOfLines={2}>
                      {w.title || hostOf(w.url)}
                    </Text>
                    <Text variant="footnote" tone="faint" numberOfLines={1}>
                      {hostOf(w.url)}
                    </Text>
                  </View>
                  <Icon name="open-outline" size={16} color={t.colors.textFaint} />
                </Pressable>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}

      {parsed.numbered.length ? (
        <View style={styles.group}>
          <Text variant="footnote" tone="muted" style={styles.bold}>
            From your notes
          </Text>
          <ChipRow>
            {parsed.numbered.map((s) => (
              <SourceChip key={s.ref} index={s.number} entryId={s.entryId} />
            ))}
          </ChipRow>
        </View>
      ) : null}

      {shownThings.length ? (
        <View style={styles.group}>
          <Text variant="footnote" tone="muted" style={styles.bold}>
            Looked at
          </Text>
          <ChipRow>
            {shownThings.map((th) => (
              <ThingChip key={th.id} thing={th} />
            ))}
            {moreThings > 0 ? (
              <Text variant="footnote" tone="muted" style={styles.more}>
                +{moreThings}
              </Text>
            ) : null}
          </ChipRow>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  webTag: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  waiting: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 24 },
  failedWrap: { gap: 10 },
  failed: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  answer: { gap: 14 },
  webBlock: { gap: 6 },
  blockTitle: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  webRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, paddingVertical: 6 },
  group: { gap: 8 },
  bold: { fontWeight: '600' },
  more: { alignSelf: 'center', paddingHorizontal: 2 },
  flex: { flex: 1, minWidth: 0 },
});
