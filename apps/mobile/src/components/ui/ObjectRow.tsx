import { isValidElement, type ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { displayName } from '@/src/lib/text';
import { isDay } from '@/src/lib/kinds';
import { openThing } from '@/src/lib/nav';
import { useTheme } from '@/src/theme';
import { AuthImage } from './AuthImage';
import { KindBadge, SelfBadge } from './Badge';
import { KindIcon } from './KindIcon';
import { ListRow } from './ListRow';
import { Text } from './Text';

export type ObjectRowThing = {
  id: string;
  name: string;
  type: string;
  summary?: string | null;
  tags?: string[];
  file_entry_id?: string | null;
  is_self?: boolean;
  is_agent?: boolean;
  /** For an opinion: whose it is. */
  holder?: 'self' | 'agent' | null;
};

export type ObjectRowProps = {
  thing: ObjectRowThing;
  /** Under the name. Default: the summary (one line). */
  subtitle?: ReactNode;
  /** Default: open the page. Days are never links. */
  onPress?: () => void;
  /** Hide the kind badge (e.g. inside a section that already says the kind). */
  hideBadge?: boolean;
  right?: ReactNode;
  separator?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

/** One object in a list: icon (or photo thumb), name, kind badge, You/Assistant badge. */
export function ObjectRow({ thing, subtitle, onPress, hideBadge, right, separator, style, testID }: ObjectRowProps) {
  const t = useTheme();
  const name = displayName(thing);
  const k = t.kind(thing.type);
  const day = isDay(thing.type);
  const left =
    thing.type === 'photo' && thing.file_entry_id ? (
      <AuthImage entryId={thing.file_entry_id} style={{ width: 36, height: 36, borderRadius: t.radii.sm }} />
    ) : (
      <KindIcon type={thing.type} size={18} tinted circle={36} />
    );
  const whose = thing.holder === 'self' ? 'Yours' : thing.holder === 'agent' ? "Assistant's" : '';
  const defaultSub = [whose, thing.summary ?? ''].filter(Boolean).join(' · ');
  const sub =
    subtitle ??
    (defaultSub ? (
      <Text variant="subhead" tone="muted" numberOfLines={1}>
        {defaultSub}
      </Text>
    ) : null);
  return (
    <ListRow
      testID={testID}
      style={style}
      separator={separator}
      left={left}
      title={
        <View style={styles.titleRow}>
          <Text variant="callout" style={styles.name} numberOfLines={2}>
            {name}
          </Text>
          {!hideBadge ? <KindBadge type={thing.type} /> : null}
          <SelfBadge thing={thing} />
        </View>
      }
      subtitle={typeof sub === 'string' ? <Text variant="subhead" tone="muted" numberOfLines={2}>{sub}</Text> : sub}
      right={right}
      onPress={day ? undefined : (onPress ?? (() => openThing(thing)))}
      accessibilityLabel={[
        `${name}, ${k.label}${thing.is_self ? ', you' : thing.is_agent ? ', assistant' : ''}`,
        subtitle === undefined ? defaultSub : textOf(subtitle),
      ]
        .filter(Boolean)
        .join('. ')}
      accessibilityHint={day ? undefined : 'Opens the page'}
    />
  );
}

/** The plain words inside a subtitle (a string or Text elements), for VoiceOver. */
function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return '';
}

const styles = StyleSheet.create({
  titleRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
  name: { fontWeight: '500', flexShrink: 1 },
});
