import { useState } from 'react';
import { Modal, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useThing } from '@/src/api';
import type { ThingProfile } from '@/src/api/types';
import { AuthImage, Button, ErrorState, Icon, IconButton, KindIcon, LoadingState, ObjectRow, SelfBadge, TagChip, Text } from '@/src/components/ui';
import { holderLabel } from '@/src/features/browse/logic';
import { haptics } from '@/src/lib';
import { isDay } from '@/src/lib/kinds';
import { openFile, openTag, openThing } from '@/src/lib/nav';
import { displayName, hostOf } from '@/src/lib/text';
import { useTheme } from '@/src/theme';
import { countLine, facetsFor, type Facet } from './facets';

export type NodeCardProps = {
  /** The bubble that was tapped; null = closed. */
  id: string | null;
  onClose: () => void;
};

/**
 * Tap a bubble on the map: everything about it in one card, laid out for what it is (a person
 * shows work, people, talks; a talk shows when, who and what about; a photo shows the photo...).
 * Tapping anything inside moves the card to that thing, with a back arrow.
 */
export function NodeCard({ id, onClose }: NodeCardProps) {
  return (
    <Modal
      visible={!!id}
      animationType="slide"
      presentationStyle={Platform.OS === 'ios' ? 'pageSheet' : undefined}
      transparent={Platform.OS !== 'ios'}
      onRequestClose={onClose}
    >
      {id ? <CardBody key={id} first={id} onClose={onClose} /> : null}
    </Modal>
  );
}

function CardBody({ first, onClose }: { first: string; onClose: () => void }) {
  const t = useTheme();
  const [trail, setTrail] = useState<string[]>([first]);
  const current = trail[trail.length - 1];
  const thing = useThing(current);

  const go = (next: string) => {
    haptics.selection();
    setTrail((x) => [...x, next]);
  };
  const back = () => setTrail((x) => x.slice(0, -1));
  // Leave the card first, then open: a page pushed under an open sheet would stay hidden.
  const leaveTo = (open: () => void) => {
    onClose();
    setTimeout(open, Platform.OS === 'ios' ? 350 : 0);
  };

  return (
    <SafeAreaView
      edges={Platform.OS === 'ios' ? ['bottom'] : ['top', 'bottom']}
      style={[
        styles.sheet,
        { backgroundColor: t.colors.bg },
        Platform.OS !== 'ios' ? [styles.floating, { borderColor: t.colors.border, borderRadius: t.radii.lg }] : null,
      ]}
    >
      <View style={[styles.head, { paddingHorizontal: t.spacing.sm }]}>
        {trail.length > 1 ? (
          <IconButton icon="chevron-back" accessibilityLabel="Back" onPress={back} />
        ) : (
          <View style={styles.headSpacer} />
        )}
        <View style={[styles.grabber, { backgroundColor: t.colors.border }]} />
        <IconButton icon="close" accessibilityLabel="Close" onPress={onClose} />
      </View>

      {thing.isPending ? (
        <LoadingState variant="row" count={5} />
      ) : thing.error || !thing.data ? (
        <ErrorState error={thing.error} onRetry={() => thing.refetch()} onBack={trail.length > 1 ? back : onClose} />
      ) : (
        <ScrollView contentContainerStyle={{ paddingHorizontal: t.spacing.gutter, paddingBottom: t.spacing.xxl }}>
          <CardHeader p={thing.data} />
          {facetsFor(thing.data).map((f) => (
            <FacetBlock
              key={f.key}
              facet={f}
              name={displayName(thing.data)}
              onPick={(ref) => (isDay(ref.type) ? undefined : go(ref.id))}
              onOpenFile={(entryId) => leaveTo(() => openFile(entryId))}
            />
          ))}
          {thing.data.tags.length ? (
            <View style={[styles.tags, { marginTop: t.spacing.section }]}>
              {thing.data.tags.map((tag) => (
                <TagChip key={tag} name={tag} small onPress={() => leaveTo(() => openTag(tag))} />
              ))}
            </View>
          ) : null}
          {!isDay(thing.data.type) ? (
            <Button
              label="Open full page"
              icon="arrow-forward"
              fullWidth
              style={{ marginTop: t.spacing.section }}
              onPress={() => {
                const p = thing.data!;
                leaveTo(() => openThing(p));
              }}
            />
          ) : null}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

function CardHeader({ p }: { p: ThingProfile }) {
  const t = useTheme();
  const k = t.kind(p.type);
  const whose = p.type === 'opinion' ? holderLabel(p.holder) : null;
  const kindText = p.is_agent ? 'Assistant' : [k.label, whose].filter(Boolean).join(' · ');
  const counts = countLine(p);
  return (
    <View style={[styles.header, { gap: t.spacing.md, marginBottom: t.spacing.sm }]}>
      <KindIcon type={p.type} size={26} tinted circle={56} />
      <View style={styles.headerText}>
        <Text variant="title" numberOfLines={3} accessibilityRole="header">
          {displayName(p)}
        </Text>
        <View style={[styles.kindRow, { gap: t.spacing.sm }]}>
          <Text variant="subhead" color={k.color}>
            {kindText}
          </Text>
          <SelfBadge thing={p} />
        </View>
        {counts ? (
          <Text variant="footnote" tone="faint" style={{ marginTop: 2 }}>
            {counts}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function FacetBlock({
  facet,
  name,
  onPick,
  onOpenFile,
}: {
  facet: Facet;
  /** The page's name (the photo's label). */
  name: string;
  onPick: (ref: { id: string; type: string }) => void;
  onOpenFile: (entryId: string) => void;
}) {
  const t = useTheme();
  const title = (text: string) => (
    <Text variant="footnote" tone="muted" style={[styles.blockTitle, { marginBottom: t.spacing.xs }]} accessibilityRole="header">
      {text}
    </Text>
  );
  const block = { marginTop: t.spacing.section };

  switch (facet.kind) {
    case 'text':
      return (
        <View style={block}>
          {title(facet.title)}
          <Text variant="body">{facet.text}</Text>
        </View>
      );
    case 'notes':
      return (
        <View style={block}>
          {title(facet.title)}
          {facet.facts.map((f) => (
            <View key={f.id} style={[styles.note, { gap: t.spacing.sm, paddingVertical: t.spacing.xs }]}>
              <View style={[styles.dot, { backgroundColor: t.colors.textFaint }]} />
              <View style={styles.noteText}>
                <Text variant="callout">{f.text}</Text>
                {f.origin === 'web' ? (
                  <View style={styles.webTag}>
                    <Icon name="globe-outline" size={12} color={t.colors.textMuted} />
                    <Text variant="footnote" tone="muted">
                      From the web{f.source_url ? ` · ${hostOf(f.source_url)}` : ''}
                    </Text>
                  </View>
                ) : null}
              </View>
            </View>
          ))}
        </View>
      );
    case 'photo':
      return (
        <View style={block}>
          <AuthImage
            entryId={facet.entryId}
            contentFit="cover"
            style={{ width: '100%', aspectRatio: 4 / 3, borderRadius: t.radii.md }}
            accessibilityLabel={name}
          />
          <Button label="View full screen" variant="plain" size="sm" onPress={() => onOpenFile(facet.entryId)} />
        </View>
      );
    case 'file':
      return (
        <View style={block}>
          <Button label="Open the PDF" icon="document-text-outline" variant="secondary" fullWidth onPress={() => onOpenFile(facet.entryId)} />
        </View>
      );
    case 'things':
      return (
        <View style={block}>
          {title(`${facet.title} · ${facet.items.length}`)}
          {facet.items.map(({ ref, detail }, i) => (
            <ObjectRow
              key={`${ref.id}:${i}`}
              thing={ref}
              hideBadge
              separator={i < facet.items.length - 1}
              subtitle={
                detail ? (
                  <Text variant="subhead" tone="muted" numberOfLines={1}>
                    {detail}
                  </Text>
                ) : undefined
              }
              onPress={() => onPick(ref)}
            />
          ))}
        </View>
      );
  }
}

const styles = StyleSheet.create({
  sheet: { flex: 1 },
  floating: { margin: 16, marginTop: 80, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 52 },
  headSpacer: { width: 44 },
  grabber: { width: 36, height: 5, borderRadius: 3 },
  header: { flexDirection: 'row', alignItems: 'center' },
  headerText: { flex: 1 },
  kindRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' },
  blockTitle: { fontWeight: '600' },
  webTag: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  note: { flexDirection: 'row', alignItems: 'flex-start' },
  dot: { width: 5, height: 5, borderRadius: 3, marginTop: 8 },
  noteText: { flex: 1 },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
});
