import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Button, Card, CitedText, Dots, Icon, OwnerBubble, SourceChip, Text } from '@/src/components/ui';
import { parseCitations } from '@/src/lib/text';
import { useTheme } from '@/src/theme';
import { PendingRequest } from './PendingRequest';
import { PolledEntryRow } from './PolledEntryRow';
import { updateTurn } from './turns';
import type { Decision, Turn, TurnText, TurnUpload } from './types';
import { uploadLabel } from './useSend';

const SAVED_COPY = {
  link: 'Saving the link. It will be read and filed.',
  aiOff: "Saved as a note. The assistant isn't set up yet, so it will be filed once it is.",
  aiError: "Saved as a note. The assistant couldn't answer just now.",
  manual: 'Saved as a note.',
} as const;

export type TurnActions = {
  onRetry: (turnId: string) => void;
  onSaveAsNote: (turnId: string) => void;
  /** Another send is running: retry buttons wait. */
  busy: boolean;
};

/** One send and what came back (DESIGN.md 4.1, "AgentTurn card"). */
export function TurnCard({ turn, actions }: { turn: Turn; actions: TurnActions }) {
  const t = useTheme();
  return (
    <Card style={{ gap: t.spacing.md }}>
      {turn.message ? <OwnerBubble text={turn.message} /> : null}
      {turn.uploads.map((u) => (
        <UploadLine key={u.key} upload={u} />
      ))}
      {turn.text ? <TextPart turn={turn} text={turn.text} actions={actions} /> : null}
    </Card>
  );
}

function StatusLine({ text, tone = 'muted', working }: { text: string; tone?: 'muted' | 'danger'; working?: boolean }) {
  const t = useTheme();
  return (
    <View style={styles.statusLine} accessibilityLiveRegion="polite">
      <Text variant="subhead" tone={tone} style={styles.flexShrink}>
        {text}
      </Text>
      {working ? <Dots color={t.colors.textMuted} /> : null}
    </View>
  );
}

function UploadLine({ upload }: { upload: TurnUpload }) {
  const label = uploadLabel(upload.kind);
  if (upload.state === 'saving') return <StatusLine text={`Saving ${label}`} working />;
  if (upload.state === 'failed') return <StatusLine text={upload.message ?? `Couldn't save the ${label}.`} tone="danger" />;
  return upload.entryId ? <PolledEntryRow entryId={upload.entryId} /> : null;
}

function ThinkingLine({ startedAt }: { startedAt: number }) {
  const [slow, setSlow] = useState(() => Date.now() - startedAt > 10_000);
  useEffect(() => {
    if (slow) return;
    const timer = setTimeout(() => setSlow(true), Math.max(0, 10_000 - (Date.now() - startedAt)));
    return () => clearTimeout(timer);
  }, [slow, startedAt]);
  return <StatusLine text={slow ? 'Still working' : 'Thinking'} working />;
}

function TextPart({ turn, text, actions }: { turn: Turn; text: TurnText; actions: TurnActions }) {
  const t = useTheme();
  switch (text.type) {
    case 'thinking':
      return <ThinkingLine startedAt={text.startedAt} />;
    case 'savingLink':
      return <StatusLine text="Saving the link" working />;
    case 'saved':
      return (
        <View style={{ gap: t.spacing.sm }}>
          <StatusLine text={SAVED_COPY[text.reason]} />
          <PolledEntryRow entryId={text.entryId} />
        </View>
      );
    case 'noAnswer':
      return (
        <View style={{ gap: t.spacing.sm }}>
          <StatusLine text="No answer. Your text is still in the box." />
          <View style={styles.buttons}>
            <Button
              label="Try again"
              size="sm"
              variant="primary"
              onPress={() => actions.onRetry(turn.id)}
              disabled={actions.busy}
            />
            <Button
              label="Save as note"
              size="sm"
              variant="secondary"
              onPress={() => actions.onSaveAsNote(turn.id)}
              loading={text.busy === 'save'}
              disabled={actions.busy}
            />
          </View>
        </View>
      );
    case 'failed':
      return (
        <View style={{ gap: t.spacing.sm }}>
          <StatusLine text={text.message} tone="danger" />
          {text.retry ? (
            <Button label="Try again" size="sm" variant="secondary" onPress={() => actions.onRetry(turn.id)} disabled={actions.busy} />
          ) : null}
        </View>
      );
    case 'agent':
      return <AgentReply turn={turn} text={text} />;
  }
}

function AgentReply({ turn, text }: { turn: Turn; text: Extract<TurnText, { type: 'agent' }> }) {
  const t = useTheme();
  const { out, decisions } = text;
  const numbered = useMemo(() => parseCitations(out.reply, out.sources).numbered, [out.reply, out.sources]);
  const reply = out.reply.trim();
  const setDecision = (id: string, d: Decision) =>
    updateTurn(turn.id, (cur) =>
      cur.text?.type === 'agent' ? { ...cur, text: { ...cur.text, decisions: { ...cur.text.decisions, [id]: d } } } : cur,
    );

  return (
    <View style={{ gap: t.spacing.lg }}>
      {reply ? <CitedText text={reply} sources={out.sources} /> : null}

      {out.did.length ? (
        <View style={{ gap: t.spacing.sm }}>
          <Label text="Done" />
          {out.did.map((d, i) => (
            <View key={i} style={styles.didRow}>
              <Icon name="checkmark-circle" size={18} color={t.colors.success} style={styles.didIcon} />
              <Text variant="subhead" style={styles.flexShrink}>
                {d}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      {out.saved_entry_ids.length ? (
        <View>
          <Label text={out.saved_entry_ids.length === 1 ? 'Filing' : `Filing ${out.saved_entry_ids.length}`} />
          {out.saved_entry_ids.map((id) => (
            <PolledEntryRow key={id} entryId={id} />
          ))}
        </View>
      ) : null}

      {numbered.length ? (
        <View style={{ gap: t.spacing.sm }}>
          <Label text="From your notes" />
          <View style={styles.sources}>
            {numbered.map((s) => (
              <SourceChip key={s.ref} index={s.number} entryId={s.entryId} />
            ))}
          </View>
        </View>
      ) : null}

      {out.pending.length ? (
        <View style={{ gap: t.spacing.sm }}>
          <Label text={out.pending.length === 1 ? 'A question for you' : 'Questions for you'} />
          {out.pending.map((p) => (
            <PendingRequest key={p.id} suggestion={p} decided={decisions[p.id]} onDecided={(d) => setDecision(p.id, d)} />
          ))}
        </View>
      ) : null}

      {!reply && !out.did.length && !out.saved_entry_ids.length && !out.pending.length ? (
        <StatusLine text="Nothing to add." />
      ) : null}
    </View>
  );
}

function Label({ text }: { text: string }) {
  return (
    <Text variant="footnote" tone="muted" style={styles.bold} accessibilityRole="header">
      {text}
    </Text>
  );
}

const styles = StyleSheet.create({
  bold: { fontWeight: '600' },
  statusLine: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 22 },
  flexShrink: { flexShrink: 1 },
  buttons: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  didRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  didIcon: { marginTop: 0 },
  sources: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
