import { Pressable, StyleSheet, View } from 'react-native';
import type { ThingProfile } from '@/src/api/types';
import { AuthImage, Button, Card, ChipRow, KindBadge, KindIcon, SelfBadge, TagChip, Text } from '@/src/components/ui';
import { formatDate } from '@/src/lib/dates';
import { openFile } from '@/src/lib/nav';
import { displayName } from '@/src/lib/text';
import { useTheme } from '@/src/theme';
import type { Holder } from './logic';

export type ProfileHeaderProps = {
  thing: ThingProfile;
  /** The day it is on (attached objects), as YYYY-MM-DD. */
  day: string | null;
  /** On an opinion's own page: whose it is. */
  holder?: Holder | null;
};

/**
 * Main objects (person, company, idea) feel primary: a card with the kind tint on top, a large
 * icon and the name in `title`. Attached objects sit on the background, smaller.
 */
export function ProfileHeader({ thing, day, holder }: ProfileHeaderProps) {
  const t = useTheme();
  const k = t.kind(thing.type);
  const name = displayName(thing);
  const aliases = thing.aliases.length ? (
    <Text variant="footnote" tone="muted" selectable>
      Also called {thing.aliases.join(', ')}
    </Text>
  ) : null;
  const summary = thing.summary ? (
    <Text variant="body" tone="muted" selectable>
      {thing.summary}
    </Text>
  ) : null;
  const tags = thing.tags.length ? (
    <ChipRow style={{ marginTop: t.spacing.xs }}>
      {thing.tags.map((tag) => (
        <TagChip key={tag} name={tag} />
      ))}
    </ChipRow>
  ) : null;

  if (thing.main) {
    return (
      <Card accentTop={k.color} style={{ marginTop: t.spacing.sm }}>
        <View style={styles.mainTop}>
          <KindIcon type={thing.type} size={28} tinted circle={56} />
          <View style={styles.mainName}>
            <Text variant="title" accessibilityRole="header" selectable>
              {name}
            </Text>
            <View style={styles.badges}>
              <KindBadge type={thing.type} />
              <SelfBadge thing={thing} />
            </View>
          </View>
        </View>
        <View style={[styles.stack, { marginTop: t.spacing.md }]}>
          {aliases}
          {summary}
          {tags}
        </View>
      </Card>
    );
  }

  // The Assistant's page carries the "Assistant" badge; its type word would only repeat it.
  const metaParts = thing.is_agent ? [] : [k.label];
  if (day) metaParts.push(formatDate(day));
  if (holder) metaParts.push(holder);
  return (
    <View style={[styles.stack, { paddingTop: t.spacing.md }]}>
      <View style={styles.attachedTop}>
        <KindIcon type={thing.type} size={18} tinted circle={32} />
        <View style={styles.mainName}>
          <Text variant="titleSmall" accessibilityRole="header" selectable>
            {name}
          </Text>
          <View style={styles.badges}>
            {metaParts.length ? (
              <Text variant="footnote" tone="muted">
                {metaParts.join(' · ')}
              </Text>
            ) : null}
            <SelfBadge thing={thing} />
          </View>
        </View>
      </View>
      {aliases}
      {summary}
      {tags}
      {thing.type === 'photo' && thing.file_entry_id ? <PhotoHero entryId={thing.file_entry_id} name={name} /> : null}
      {thing.type === 'pdf' && thing.file_entry_id ? (
        <Button
          label="Open PDF"
          icon="document-text-outline"
          variant="secondary"
          onPress={() => openFile(thing.file_entry_id!)}
          style={{ marginTop: t.spacing.xs }}
        />
      ) : null}
    </View>
  );
}

function PhotoHero({ entryId, name }: { entryId: string; name: string }) {
  const t = useTheme();
  return (
    <Pressable
      onPress={() => openFile(entryId)}
      accessibilityRole="imagebutton"
      accessibilityLabel={`Photo: ${name}`}
      accessibilityHint="Opens the original"
      style={({ pressed }) => [{ marginTop: t.spacing.sm, borderRadius: t.radii.md, overflow: 'hidden', opacity: pressed ? 0.85 : 1 }]}
    >
      <AuthImage entryId={entryId} style={styles.hero} contentFit="cover" />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  mainTop: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  attachedTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  mainName: { flex: 1, gap: 6, minWidth: 0 },
  badges: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  stack: { gap: 8 },
  hero: { width: '100%', aspectRatio: 4 / 3 },
});
