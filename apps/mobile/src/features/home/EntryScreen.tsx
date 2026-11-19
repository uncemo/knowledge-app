import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import type { EntryDetail, FactOut, SuggestionOut } from '@/src/api/types';
import { useEntry, useRetryEntries } from '@/src/api/hooks';
import {
  AuthImage,
  Button,
  Card,
  ChipRow,
  ErrorState,
  FactRow,
  Icon,
  LineRow,
  ListRow,
  ObjectRow,
  Screen,
  Section,
  Skeleton,
  StatusPill,
  TagChip,
  Text,
  useToast,
} from '@/src/components/ui';
import { LONG_WAIT_MS, useAiStatus } from '@/src/lib/aiStatus';
import { formatDateTime } from '@/src/lib/dates';
import { toAppError } from '@/src/lib/errors';
import { haptics } from '@/src/lib/haptics';
import { entryKindOf, suggestionKindOf, withoutDays } from '@/src/lib/kinds';
import { openFile, openSuggestions, openUrl } from '@/src/lib/nav';
import { cleanError, hostOf } from '@/src/lib/text';
import { useTheme } from '@/src/theme';

/** A note is not a page: its own words when it is missing. */
export const NOTE_GONE = { title: 'This note no longer exists.', body: 'The page it was on may have been deleted.' };

/** One note and everything filed from it (DESIGN.md 4.2). */
export function EntryScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const query = useEntry(id, { poll: true });
  const [refreshing, setRefreshing] = useState(false);
  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await query.refetch();
    } finally {
      setRefreshing(false);
    }
  };

  if (!query.data) {
    return (
      <Screen edges={[]} scroll>
        {query.isPending ? (
          <View style={styles.loading}>
            <Skeleton variant="card" />
            <Skeleton variant="row" count={3} />
          </View>
        ) : (
          <ErrorState
            error={query.error}
            onRetry={() => void query.refetch()}
            {...(toAppError(query.error).kind === 'notFound' ? NOTE_GONE : null)}
          />
        )}
      </Screen>
    );
  }

  return (
    <Screen edges={[]} scroll refreshing={refreshing} onRefresh={() => void onRefresh()}>
      <EntryBody entry={query.data} onRetried={query.restartPolling} />
    </Screen>
  );
}

function EntryBody({ entry, onRetried }: { entry: EntryDetail; onRetried: () => void }) {
  const t = useTheme();
  const kind = entryKindOf(entry.kind);
  const things = withoutDays(entry.things);
  const created = things.filter((th) => th.created);
  const mentioned = things.filter((th) => !th.created);
  const ended = [
    ...entry.ended_links.map((l) => ({ key: `l${l.id}`, line: l })),
    ...entry.ended_facts.map((f) => ({ key: `f${f.id}`, fact: f })),
  ];

  return (
    <View style={{ paddingTop: t.spacing.sm }}>
      <View style={styles.meta}>
        <Text variant="footnote" tone="muted">
          {kind.label} · {formatDateTime(entry.created_at)}
        </Text>
        <StatusPill status={entry.status} />
      </View>

      <Original entry={entry} />
      <StatusBlock entry={entry} onRetried={onRetried} />

      <Section title="New pages" items={created} renderItem={(th) => <ObjectRow key={th.id} thing={th} />} />
      <Section title="Mentioned" items={mentioned} renderItem={(th) => <ObjectRow key={th.id} thing={th} />} />
      <Section title="Notes added" items={entry.facts} renderItem={(f) => <FactRow key={f.id} fact={notHere(f, entry.id)} showThing />} />
      <Section title="Lines drawn" items={entry.links} renderItem={(l) => <LineRow key={l.id} line={l} showTags={false} />} />
      <Section
        title="Ended"
        items={ended}
        renderItem={(x) =>
          'line' in x && x.line ? (
            <LineRow key={x.key} line={x.line} showTags={false} />
          ) : 'fact' in x && x.fact ? (
            <FactRow key={x.key} fact={notHere(x.fact, entry.id)} showThing />
          ) : null
        }
      />
      <Section title="Tags" items={entry.tags} count={entry.tags.length}>
        <ChipRow>
          {entry.tags.map((tag) => (
            <TagChip key={tag} name={tag} />
          ))}
        </ChipRow>
      </Section>
      <Section
        title="Suggestions it raised"
        items={entry.suggestions}
        renderItem={(s) => <SuggestionRow key={s.id} suggestion={s} />}
      />
    </View>
  );
}

/** A note row on its own note's screen must not link back to the same screen. */
function notHere(fact: FactOut, entryId: string): FactOut {
  return fact.entry_id === entryId ? { ...fact, entry_id: null } : fact;
}

/** What came in: the text, the link, the photo, the PDF or what was said. */
function Original({ entry }: { entry: EntryDetail }) {
  const t = useTheme();
  const text = entry.raw_text?.trim() ?? '';
  const gap = { marginTop: t.spacing.lg };

  if (entry.kind === 'link') {
    const url = entry.source_url ?? '';
    return (
      <View style={gap}>
        <Card style={{ gap: t.spacing.sm }}>
          <View style={styles.row}>
            <Icon name="link-outline" size={18} color={t.colors.textMuted} />
            <Text variant="headline" numberOfLines={1} style={styles.flex}>
              {hostOf(url) || 'Link'}
            </Text>
          </View>
          <Text variant="footnote" tone="muted" selectable numberOfLines={3}>
            {url}
          </Text>
          {url ? <Button label="Open link" icon="open-outline" size="sm" variant="secondary" onPress={() => void openUrl(url)} /> : null}
        </Card>
        {text ? <ReadText title="What it says" text={text} /> : null}
      </View>
    );
  }

  if (entry.kind === 'photo') {
    return (
      <View style={gap}>
        {entry.has_file ? (
          <Pressable onPress={() => openFile(entry.id)} accessibilityRole="imagebutton" accessibilityLabel="Photo. Open full screen">
            <AuthImage entryId={entry.id} contentFit="cover" style={[styles.photo, { borderRadius: t.radii.md }]} />
          </Pressable>
        ) : (
          <MissingFile label="The photo isn't stored any more." />
        )}
        {text ? <ReadText title="What it shows" text={text} /> : null}
      </View>
    );
  }

  if (entry.kind === 'pdf') {
    return (
      <View style={gap}>
        {entry.has_file ? (
          <Card padded={false}>
            <ListRow
              title="Open PDF"
              left={<Icon name="document-text-outline" size={22} color={t.colors.textMuted} />}
              onPress={() => openFile(entry.id)}
              chevron
              separator={false}
              style={{ paddingHorizontal: t.spacing.lg }}
            />
          </Card>
        ) : (
          <MissingFile label="The PDF isn't stored any more." />
        )}
        {text ? <ReadText title="What it says" text={text} /> : null}
      </View>
    );
  }

  if (entry.kind === 'voice') {
    return (
      <View style={gap}>
        <Text variant="headline" accessibilityRole="header" style={{ marginBottom: t.spacing.sm }}>
          What was said
        </Text>
        {text ? (
          <Text variant="body" selectable>
            {text}
          </Text>
        ) : (
          <Text variant="subhead" tone="muted">
            The words will appear here once it is filed.
          </Text>
        )}
      </View>
    );
  }

  return (
    <View style={gap}>
      {text ? (
        <Text variant="body" selectable>
          {text}
        </Text>
      ) : (
        <Text variant="body" tone="muted">
          This note has no text.
        </Text>
      )}
    </View>
  );
}

/** Text read from a link, photo or PDF: 6 lines, then "Show more". */
function ReadText({ title, text }: { title: string; text: string }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const long = text.length > 400 || text.split('\n').length > 6;
  return (
    <View style={{ marginTop: t.spacing.section }}>
      <Text variant="headline" accessibilityRole="header" style={{ marginBottom: t.spacing.sm }}>
        {title}
      </Text>
      <Text variant="body" selectable numberOfLines={open || !long ? undefined : 6}>
        {text}
      </Text>
      {long && !open ? (
        <Pressable onPress={() => setOpen(true)} accessibilityRole="button" accessibilityLabel="Show more" style={styles.more}>
          <Text variant="callout" tone="accent">
            Show more
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function MissingFile({ label }: { label: string }) {
  return (
    <Text variant="subhead" tone="muted">
      {label}
    </Text>
  );
}

/** Only when not filed yet: waiting, filing, or couldn't file with Try again. */
function StatusBlock({ entry, onRetried }: { entry: EntryDetail; onRetried: () => void }) {
  const t = useTheme();
  const toast = useToast();
  const { unavailable } = useAiStatus();
  const retry = useRetryEntries();
  const [error, setError] = useState<string | null>(null);
  // Kept current, so a note that has waited long enough switches to the "once the assistant can
  // get to it" line without leaving the screen.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  if (entry.status === 'done') return null;

  if (entry.status === 'pending' || entry.status === 'processing') {
    const pending = entry.status === 'pending';
    // Rule 17: never promise "under a minute" when the assistant is off or has not got to it.
    const longWait = now - new Date(entry.created_at).getTime() > LONG_WAIT_MS;
    return (
      <Card style={{ marginTop: t.spacing.section, gap: t.spacing.xs }}>
        <View style={styles.row}>
          <Icon name={pending ? 'time-outline' : 'sync-outline'} size={18} color={pending ? t.colors.warning : t.colors.accent} />
          <Text variant="headline" style={styles.flex}>
            {pending ? 'Waiting to be filed.' : 'Filing now...'}
          </Text>
        </View>
        {pending ? (
          <Text variant="subhead" tone="muted">
            {unavailable
              ? "The assistant isn't set up on your server yet, so this will be filed once it is."
              : longWait
                ? 'It will be filed once the assistant can get to it.'
                : 'This usually takes under a minute.'}
          </Text>
        ) : null}
      </Card>
    );
  }

  const reason = cleanError(entry.error);
  const tries = entry.attempts === 1 ? 'Tried once.' : entry.attempts > 1 ? `Tried ${entry.attempts} times.` : '';
  return (
    <Card style={{ marginTop: t.spacing.section, gap: t.spacing.sm }}>
      <View style={styles.row}>
        <Icon name="alert-circle" size={20} color={t.colors.danger} />
        <Text variant="headline" style={styles.flex}>
          Couldn&apos;t file this
        </Text>
      </View>
      {reason ? (
        <Text variant="subhead" selectable>
          {reason}
        </Text>
      ) : null}
      {tries ? (
        <Text variant="footnote" tone="muted">
          {tries}
        </Text>
      ) : null}
      {error ? (
        <Text variant="subhead" tone="danger">
          {error}
        </Text>
      ) : null}
      <Button
        label="Try again"
        icon="refresh"
        loading={retry.isPending}
        onPress={() => {
          haptics.impactLight();
          setError(null);
          retry.mutate(undefined, {
            onSuccess: () => {
              toast.show('Trying again. It can take a few minutes.');
              onRetried();
            },
            onError: (err) => {
              const e = toAppError(err);
              if (e.kind !== 'auth') setError(e.kind === 'offline' ? "Can't reach your server. Try again." : e.message);
            },
          });
        }}
        style={{ marginTop: t.spacing.xs }}
      />
    </Card>
  );
}

const STATUS_WORDS: Record<string, string> = { accepted: 'Accepted', dismissed: 'Dismissed', saved: 'Saved' };

/**
 * Only a suggestion still to be decided (New) or kept (Saved) is in a list, so only those open
 * Suggestions, on the list that holds them. A decided one is just a line of history.
 */
function SuggestionRow({ suggestion: s }: { suggestion: SuggestionOut }) {
  const t = useTheme();
  const k = suggestionKindOf(s.kind);
  const status = STATUS_WORDS[s.status];
  const open = s.status === 'pending' || s.status === 'saved';
  return (
    <ListRow
      title={s.title}
      subtitle={status ? `${k.label} · ${status}` : k.label}
      titleLines={2}
      left={<Icon name={k.icon} size={20} color={t.colors.textMuted} />}
      onPress={open ? () => openSuggestions({ tab: s.status === 'saved' ? 'saved' : 'pending' }) : undefined}
      chevron={open}
      accessibilityHint={open ? (s.status === 'saved' ? 'Opens Saved suggestions' : 'Opens Suggestions') : undefined}
    />
  );
}

const styles = StyleSheet.create({
  loading: { paddingTop: 16, gap: 8 },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  flex: { flex: 1 },
  photo: { width: '100%', aspectRatio: 4 / 3 },
  more: { minHeight: 44, justifyContent: 'center' },
});
