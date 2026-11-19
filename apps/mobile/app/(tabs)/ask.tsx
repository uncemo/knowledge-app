import { useEffect, useRef, useState } from 'react';
import { FlatList, StyleSheet, Switch, TextInput, View } from 'react-native';
import { useAsk } from '@/src/api';
import { AiBanner, Card, EmptyState, Header, IconButton, Screen, SendButton, Text } from '@/src/components/ui';
import {
  askHistory,
  clearAskTurns,
  finishAskTurn,
  getAskTurns,
  setAskWeb,
  startAskTurn,
  useAskTurns,
  useAskWeb,
  type AskTurn,
} from '@/src/features/more/askSession';
import { AskTurnCard } from '@/src/features/more/AskTurnCard';
import { haptics, toAppError } from '@/src/lib';
import { kvGet, kvSet } from '@/src/storage';
import { useTheme } from '@/src/theme';

const DRAFT_KEY = 'ask.draft';
const MAX_QUESTION = 4_000;

const COPY = {
  aiOff: "The assistant isn't set up on your server yet, so questions can't be answered. You can still browse everything.",
  offline: "Can't reach your server. Your question is still in the box.",
  server: 'The server had a problem. Your question is still in the box. Try again in a moment.',
};

/** Ask (DESIGN.md 4.8): a question about the notes, optionally with a web search. */
export default function AskScreen() {
  const t = useTheme();
  const turns = useAskTurns();
  const web = useAskWeb();
  const ask = useAsk();
  const [draft, setDraft] = useState('');
  const [draftLoaded, setDraftLoaded] = useState(false);
  const inputRef = useRef<TextInput>(null);

  // The draft stays on the device until the server answers (rule 19).
  useEffect(() => {
    let alive = true;
    void kvGet<string>(DRAFT_KEY).then((saved) => {
      if (!alive) return;
      if (saved) setDraft((d) => d || saved);
      setDraftLoaded(true);
    });
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => {
    if (!draftLoaded) return;
    const timer = setTimeout(() => void kvSet(DRAFT_KEY, draft), 500);
    return () => clearTimeout(timer);
  }, [draft, draftLoaded]);

  const waiting = turns.some((x) => x.status === 'waiting');
  const question = draft.trim();
  const tooLong = question.length > MAX_QUESTION;
  const canSend = question.length > 0 && !tooLong && !waiting;
  const [focused, setFocused] = useState(false);

  // A failed turn is dropped by startAskTurn, so "Try again" replaces it.
  const run = async (q: string, useWeb: boolean) => {
    haptics.impactLight();
    const history = askHistory(getAskTurns());
    const id = startAskTurn(q, useWeb);
    try {
      const out = await ask.mutateAsync({ question: q, web: useWeb, history });
      finishAskTurn(id, { status: 'answered', out });
      // Clear the box only if it still holds what was sent. Otherwise the owner typed the next
      // question meanwhile: the box and its saved draft keep it.
      setDraft((d) => {
        if (d.trim() !== q) return d;
        void kvSet(DRAFT_KEY, '');
        return '';
      });
    } catch (err) {
      // A 401 goes to Setup on its own (and sign-out clears the turns); the draft is kept.
      const e = toAppError(err);
      const message =
        e.kind === 'aiOff' ? COPY.aiOff : e.kind === 'offline' ? COPY.offline : e.kind === 'invalid' ? e.message : COPY.server;
      finishAskTurn(id, { status: 'failed', message });
    }
  };

  const send = () => {
    if (canSend) void run(question, web);
  };

  const retry = (turn: AskTurn) => {
    if (!waiting) void run(turn.question, turn.web);
  };

  const newConversation = () => {
    clearAskTurns();
    inputRef.current?.focus();
  };

  // Same shape as Home: the header and box stay put, the turns scroll under them.
  return (
    <Screen edges={['top']}>
      <View style={styles.top}>
        <Header
          title="Ask"
          right={
            turns.length && !waiting ? (
              <IconButton icon="create-outline" accessibilityLabel="New conversation" onPress={newConversation} />
            ) : null
          }
          below={<AiBanner />}
        />

        <Card padded={false}>
          <View style={[styles.boxRow, { paddingVertical: t.spacing.xs, paddingLeft: t.spacing.lg, paddingRight: t.spacing.xs }]}>
            <TextInput
              ref={inputRef}
              value={draft}
              onChangeText={setDraft}
              placeholder="Ask about anything you've noted"
              placeholderTextColor={t.colors.textFaint}
              multiline
              maxFontSizeMultiplier={t.maxFontSizeMultiplier}
              accessibilityLabel="Your question"
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              style={[styles.input, t.type.body, { color: t.colors.text }]}
            />
            <SendButton enabled={canSend} busy={waiting} onPress={send} label="Ask" />
          </View>
          {tooLong ? (
            <Text variant="footnote" tone="danger" style={{ paddingHorizontal: t.spacing.lg, paddingBottom: t.spacing.sm }}>
              A question can be up to 4,000 characters. This one has {question.length.toLocaleString('en-GB')}.
            </Text>
          ) : null}
          <View
            style={[
              styles.webRow,
              { borderTopWidth: t.sizes.hairline, borderTopColor: t.colors.border, paddingHorizontal: t.spacing.lg, paddingVertical: t.spacing.sm },
            ]}
          >
            <View style={styles.flex}>
              <Text variant="callout">Search the web too</Text>
              {focused ? null : (
                <Text variant="footnote" tone="muted">
                  Only used when your notes don&apos;t have the answer. Web results are shown apart.
                </Text>
              )}
            </View>
            <Switch
              value={web}
              onValueChange={(v) => {
                haptics.selection();
                setAskWeb(v);
              }}
              trackColor={{ true: t.colors.accent }}
              accessibilityLabel="Search the web too"
            />
          </View>
        </Card>
      </View>

      <FlatList
        data={turns}
        keyExtractor={(turn) => turn.id}
        renderItem={({ item }) => <AskTurnCard turn={item} onRetry={waiting ? undefined : () => retry(item)} />}
        ItemSeparatorComponent={() => <View style={{ height: t.spacing.md }} />}
        ListHeaderComponent={
          turns.length ? (
            <Text variant="headline" accessibilityRole="header" style={{ marginBottom: t.spacing.md }}>
              This conversation
            </Text>
          ) : null
        }
        ListEmptyComponent={
          <EmptyState
            icon="chatbubble-ellipses-outline"
            title="Ask your notes"
            body="For example: What did Zed say about Nimbus? Who do I know in payments?"
          />
        }
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{ paddingTop: t.spacing.section, paddingBottom: t.spacing.xxxl }}
        style={styles.list}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  top: { zIndex: 1 },
  list: { flex: 1 },
  boxRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 6 },
  input: { flex: 1, minHeight: 44, maxHeight: 6 * 22 + 20, paddingTop: 11, paddingBottom: 11, outlineStyle: 'none' } as object,
  webRow: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56 },
  flex: { flex: 1, minWidth: 0 },
});
