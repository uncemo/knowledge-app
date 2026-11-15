import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme } from '@/src/theme';
import { Button } from './Button';
import { Text } from './Text';

export type ConfirmBarProps = {
  question: string;
  detail?: string | null;
  confirmLabel: string;
  cancelLabel: string;
  destructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  /** Which button's request is running: it shows a spinner, both are disabled. */
  busy?: boolean | 'confirm' | 'cancel';
  /** Error or result text under the question (danger tone). */
  error?: string | null;
  /** Hide the confirm button (e.g. after a 409). */
  hideConfirm?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

/** An inline yes/no. Never a system alert (DESIGN.md rule 5). */
export function ConfirmBar({
  question,
  detail,
  confirmLabel,
  cancelLabel,
  destructive,
  onConfirm,
  onCancel,
  busy,
  error,
  hideConfirm,
  style,
  testID,
}: ConfirmBarProps) {
  const t = useTheme();
  const running = !!busy;
  const confirmBusy = busy === true || busy === 'confirm';
  return (
    <View
      testID={testID}
      style={[
        styles.wrap,
        {
          backgroundColor: destructive ? t.colors.dangerSoft : t.colors.surfaceAlt,
          borderRadius: t.radii.md,
          padding: t.spacing.md,
          gap: t.spacing.sm,
        },
        style,
      ]}
    >
      <Text variant="callout" style={styles.q}>
        {question}
      </Text>
      {detail ? (
        <Text variant="subhead" tone="muted">
          {detail}
        </Text>
      ) : null}
      {error ? (
        <Text variant="subhead" tone="danger">
          {error}
        </Text>
      ) : null}
      <View style={styles.buttons}>
        {hideConfirm ? null : (
          <Button
            label={confirmLabel}
            variant={destructive ? 'danger' : 'primary'}
            size="sm"
            onPress={onConfirm}
            loading={confirmBusy}
            disabled={running}
          />
        )}
        <Button label={cancelLabel} variant="secondary" size="sm" onPress={onCancel} loading={busy === 'cancel'} disabled={running} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {},
  q: { fontWeight: '600' },
  buttons: { flexDirection: 'row', gap: 8, flexWrap: 'wrap', marginTop: 4 },
});
