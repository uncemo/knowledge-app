import { StyleSheet, View } from 'react-native';
import type { AttachedOut, ThingProfile } from '@/src/api/types';
import { EntryRow, FactRow, LineRow, ObjectRow, Section, Text } from '@/src/components/ui';
import { formatDate } from '@/src/lib/dates';
import { displayName } from '@/src/lib/text';
import { useTheme } from '@/src/theme';
import { LineMeta, LineTags } from './LineMeta';
import { groupLines, historyOf, otherEnd, sentenceCase, type HistoryItem, type Holder } from './logic';
import { PhotoGrid } from './PhotoGrid';

const LIMIT = 10;

/** An event, talk, PDF or opinion as it hangs off this page. */
export function AttachedRow({ item, label }: { item: AttachedOut; label?: string }) {
  const first = [item.day ? formatDate(item.day) : '', label ?? sentenceCase(item.relation)].filter(Boolean).join(' · ');
  return (
    <ObjectRow
      thing={item}
      hideBadge
      subtitle={
        <View style={styles.sub}>
          {first ? (
            <Text variant="subhead" tone="muted" numberOfLines={1}>
              {first}
            </Text>
          ) : null}
          {item.summary ? (
            <Text variant="subhead" tone="faint" numberOfLines={1}>
              {item.summary}
            </Text>
          ) : null}
        </View>
      }
    />
  );
}

export type ProfileSectionsProps = {
  thing: ThingProfile;
  /** Whose each opinion is. */
  holders: Map<string, Holder>;
};

/** Sections 1 to 9 of DESIGN.md 4.5, in the fixed order, each hidden when empty. */
export function ProfileSections({ thing, holders }: ProfileSectionsProps) {
  const t = useTheme();
  const groups = groupLines(thing.lines, thing.id, displayName(thing));
  const lineCount = groups.reduce((n, g) => n + g.lines.length, 0);
  const history = historyOf(thing);

  return (
    <>
      <Section
        title="Notes"
        items={thing.facts}
        renderItem={(fact, i) => <FactRow key={fact.id} fact={fact} separator={i < thing.facts.length - 1} />}
      />
      <Section
        title="Talks"
        items={thing.talks}
        limit={LIMIT}
        renderItem={(item) => <AttachedRow key={item.id} item={item} />}
      />
      <Section
        title="Events"
        items={thing.events}
        limit={LIMIT}
        renderItem={(item) => <AttachedRow key={item.id} item={item} />}
      />
      {thing.photos.length ? (
        <Section title="Photos" count={thing.photos.length}>
          <PhotoGrid photos={thing.photos} />
        </Section>
      ) : null}
      <Section
        title="PDFs"
        items={thing.pdfs}
        limit={LIMIT}
        renderItem={(item) => <AttachedRow key={item.id} item={item} />}
      />
      <Section
        title="Opinions"
        items={thing.opinions}
        limit={LIMIT}
        renderItem={(item) => <AttachedRow key={item.id} item={item} label={holders.get(item.id) ?? ''} />}
      />
      {groups.length ? (
        <Section title="Lines" count={lineCount}>
          {groups.map((g) => (
            <View key={g.key} style={{ marginTop: t.spacing.sm }}>
              <Text variant="footnote" tone="muted" style={styles.groupHeading} accessibilityRole="header">
                {g.heading}
              </Text>
              {g.lines.map((line) => (
                <View key={line.id}>
                  <ObjectRow thing={otherEnd(line, thing.id)} subtitle={<LineMeta line={line} />} separator={false} />
                  <LineTags line={line} />
                </View>
              ))}
            </View>
          ))}
        </Section>
      ) : null}
      <Section
        title="History"
        items={history}
        collapsible
        defaultCollapsed
        limit={LIMIT}
        renderItem={(item) => <HistoryRow key={keyOf(item)} item={item} pageId={thing.id} />}
      />
      {thing.entries.length ? (
        <Section
          title="Sources"
          items={thing.entries}
          limit={LIMIT}
          renderItem={(entry, i) => (
            <View key={entry.id}>
              {i === 0 ? (
                <Text variant="footnote" tone="faint" style={{ marginBottom: t.spacing.xs }}>
                  The notes this page came from.
                </Text>
              ) : null}
              <EntryRow entry={entry} compact separator />
            </View>
          )}
        />
      ) : null}
    </>
  );
}

function keyOf(item: HistoryItem): string {
  return item.kind === 'fact' ? `f:${item.fact.id}` : `l:${item.line.id}`;
}

function HistoryRow({ item, pageId }: { item: HistoryItem; pageId: string }) {
  if (item.kind === 'fact') return <FactRow fact={item.fact} />;
  return <LineRow line={item.line} from={pageId} showTags={false} />;
}

const styles = StyleSheet.create({
  sub: { gap: 1 },
  groupHeading: { fontWeight: '600' },
});
