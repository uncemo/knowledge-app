import { useState } from 'react';
import { View } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useThing } from '@/src/api/hooks';
import type { ThingProfile } from '@/src/api/types';
import { ErrorState, OfflinePill, Screen, Section, Skeleton, Text } from '@/src/components/ui';
import { formatDate } from '@/src/lib/dates';
import { toAppError } from '@/src/lib/errors';
import { isDay, kindOf } from '@/src/lib/kinds';
import { useOffline } from '@/src/lib/network';
import { useTheme } from '@/src/theme';
import { useOpinionHolders } from '@/src/features/browse/hooks';
import { dayOf, holderFromLines, holderLabel } from '@/src/features/browse/logic';
import { ProfileHeader } from '@/src/features/browse/ProfileHeader';
import { AttachedRow, ProfileSections } from '@/src/features/browse/ProfileSections';
import { Shortcuts } from '@/src/features/browse/Shortcuts';

/** Everything known about one object (DESIGN.md 4.5). No edit controls of any kind. */
export default function ThingScreen() {
  const t = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const thing = useThing(id);
  const offline = useOffline();
  const holders = useOpinionHolders(thing.data);
  const [refreshing, setRefreshing] = useState(false);

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await thing.refetch();
    } finally {
      setRefreshing(false);
    }
  };

  const err = thing.error ? toAppError(thing.error) : null;
  // A merged or deleted page shows the 404 state on refetch, never stale data (rule 7).
  const gone = err?.kind === 'notFound';
  const data = gone ? undefined : thing.data;
  const title = data ? (data.is_agent ? 'Assistant' : kindOf(data.type).label) : '';

  return (
    <Screen edges={[]} scroll={!!data} refreshing={refreshing} onRefresh={data ? onRefresh : undefined}>
      <Stack.Screen options={{ title, headerRight: offline && data ? () => <OfflinePill /> : undefined }} />
      {data ? (
        isDay(data.type) ? (
          <DayPage day={data} />
        ) : (
          <>
            <ProfileHeader
              thing={data}
              day={data.main ? null : dayOf(data)}
              holder={data.type === 'opinion' ? (holderLabel(data.holder) ?? holderFromLines(data.id, data.lines)) : null}
            />
            <Shortcuts thingId={data.id} name={data.name} hideSuggest={data.is_agent} />
            <ProfileSections thing={data} holders={holders} />
          </>
        )
      ) : err ? (
        <ErrorState error={err} onRetry={() => void thing.refetch()} />
      ) : (
        <View>
          <Skeleton variant="header" />
          <View style={{ marginTop: t.spacing.section }}>
            <Skeleton variant="row" count={3} />
          </View>
          <View style={{ marginTop: t.spacing.section }}>
            <Skeleton variant="row" count={3} />
          </View>
        </View>
      )}
    </Screen>
  );
}

/** A day reached by an old link: the date, and the events and talks on it. Nothing else (rule 10). */
function DayPage({ day }: { day: ThingProfile }) {
  const t = useTheme();
  const empty = !day.events.length && !day.talks.length;
  return (
    <View style={{ paddingTop: t.spacing.md }}>
      <Text variant="title" accessibilityRole="header">
        {formatDate(day.name)}
      </Text>
      {formatDate(day.name) !== formatDate(day.name, { relative: false }) ? (
        <Text variant="footnote" tone="muted" style={{ marginTop: t.spacing.xs }}>
          {formatDate(day.name, { relative: false })}
        </Text>
      ) : null}
      <Section title="Talks" items={day.talks} renderItem={(item) => <AttachedRow key={item.id} item={{ ...item, day: null }} label="" />} />
      <Section title="Events" items={day.events} renderItem={(item) => <AttachedRow key={item.id} item={{ ...item, day: null }} label="" />} />
      {empty ? (
        <Text variant="subhead" tone="muted" style={{ marginTop: t.spacing.section }}>
          Nothing is on this day.
        </Text>
      ) : null}
    </View>
  );
}
