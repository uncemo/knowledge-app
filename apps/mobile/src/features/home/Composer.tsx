import { useEffect, useRef, type RefObject } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { Image } from 'expo-image';
import { Card, Icon, IconButton, SendButton, Text, useToast } from '@/src/components/ui';
import { useTheme } from '@/src/theme';
import { addAttachments, MAX_ATTACHMENTS, removeAttachment, setDraftText, useDraft } from './draft';
import { pickFromCamera, pickFromLibrary, pickPdf, type PickResult } from './pickers';
import type { Attachment } from './types';
import { formatDuration, MAX_RECORDING_MS, MIC_OFF_TEXT, MIN_HOLD_MS, useVoiceNote } from './useVoiceNote';

const LINE = 22;
const MAX_LINES = 6;

export type ComposerProps = {
  inputRef: RefObject<TextInput | null>;
  /** A message is on its way: Send and the mic wait; the box and attach buttons stay usable. */
  busy: boolean;
  /** Attachments being sent right now (cannot be removed). */
  sendingIds?: string[];
  error: string | null;
  onSend: () => void;
  /** A finished voice note (already in the box). */
  onVoice: (a: Attachment) => void;
  /** The text or the attachments changed (clears the box error). */
  onEdit?: () => void;
};

/** The one box (DESIGN.md 4.1): attachments, text, tools, Send; or the recording bar. */
export function Composer({ inputRef, busy, sendingIds = [], error, onSend, onVoice, onEdit }: ComposerProps) {
  const t = useTheme();
  const toast = useToast();
  const draft = useDraft();
  const voice = useVoiceNote();
  const full = draft.attachments.length >= MAX_ATTACHMENTS;
  const recording = voice.phase !== 'idle';
  const holding = recording && voice.mode === 'hold';
  const canSend = !busy && !recording && (draft.text.trim().length > 0 || draft.attachments.length > 0);

  const take = (r: PickResult) => {
    if (r.attachments.length) addAttachments(r.attachments);
    if (r.message) toast.show(r.message, { tone: 'danger' });
  };

  // ------------------------------------------------------------ voice
  const hold = useRef(false);
  const releasedEarly = useRef(false);

  const deliver = (a: Attachment | null | 'tooShort') => {
    if (a === 'tooShort') {
      toast.show('Hold to record, or tap to start.');
      return;
    }
    if (!a) {
      toast.show('Nothing was recorded.');
      return;
    }
    addAttachments([a]);
    onVoice(a);
  };

  const begin = async (mode: 'tap' | 'hold') => {
    releasedEarly.current = false;
    const res = await voice.start(mode);
    if (res === 'denied') {
      hold.current = false;
      toast.show(MIC_OFF_TEXT);
      return;
    }
    if (res === 'failed') {
      hold.current = false;
      toast.show("Recording couldn't start. Try again.");
      return;
    }
    // Let go while the microphone was still getting ready (e.g. the permission prompt).
    if (mode === 'hold' && releasedEarly.current) {
      hold.current = false;
      await voice.cancel();
      toast.show('Hold to record, or tap to start.');
    }
  };

  const onMicPressOut = () => {
    if (!hold.current) return;
    if (voice.phase === 'starting') {
      releasedEarly.current = true;
      return;
    }
    hold.current = false;
    if (voice.phase === 'recording') void voice.finish(MIN_HOLD_MS).then(deliver);
  };

  // Stop automatically at 10 minutes and send what was recorded.
  const autoStopped = useRef(false);
  useEffect(() => {
    if (voice.phase !== 'recording') {
      autoStopped.current = false;
      return;
    }
    if (voice.durationMs >= MAX_RECORDING_MS && !autoStopped.current) {
      autoStopped.current = true;
      hold.current = false;
      void voice.finish().then(deliver);
    }
    // deliver is stable enough for this one-off; re-running on it would not change anything.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voice.phase, voice.durationMs]);

  return (
    <Card padded={false} style={styles.card}>
      {draft.attachments.length ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={[styles.chips, { paddingHorizontal: t.spacing.md, paddingTop: t.spacing.md }]}
          keyboardShouldPersistTaps="handled"
        >
          {draft.attachments.map((a) => (
            <AttachmentChip
              key={a.id}
              attachment={a}
              photoNumber={photoNumber(draft.attachments, a)}
              disabled={sendingIds.includes(a.id)}
              onRemove={() => {
                removeAttachment(a.id);
                onEdit?.();
              }}
            />
          ))}
        </ScrollView>
      ) : null}

      <TextInput
        ref={inputRef}
        value={draft.text}
        onChangeText={(v) => {
          setDraftText(v);
          onEdit?.();
        }}
        placeholder="Write anything: a thought, who you met, an idea"
        placeholderTextColor={t.colors.textFaint}
        multiline
        autoFocus={false}
        scrollEnabled
        textAlignVertical="top"
        maxFontSizeMultiplier={t.maxFontSizeMultiplier}
        accessibilityLabel="Write anything: a thought, who you met, an idea"
        style={[
          t.type.body,
          styles.input,
          {
            color: t.colors.text,
            minHeight: LINE * 2 + t.spacing.md * 2,
            maxHeight: LINE * MAX_LINES + t.spacing.md * 2,
            paddingHorizontal: t.spacing.lg,
            paddingTop: t.spacing.md,
            paddingBottom: t.spacing.sm,
          },
        ]}
      />

      {recording && voice.mode === 'tap' ? (
        <RecordingBar
          ms={voice.durationMs}
          starting={voice.phase === 'starting'}
          stopping={voice.phase === 'stopping'}
          onCancel={() => void voice.cancel()}
          onSend={() => void voice.finish().then(deliver)}
        />
      ) : (
        // While a press-and-hold recording runs the mic stays mounted in the same place, so
        // letting go still reaches it.
        <View style={[styles.tools, { paddingHorizontal: t.spacing.xs, paddingBottom: t.spacing.xs }]}>
          {holding ? (
            <View style={[styles.toolGroup, styles.holdGroup]} accessible accessibilityLabel={`Recording, ${formatDuration(voice.durationMs)}. Let go to send.`}>
              <View style={[styles.recDot, { backgroundColor: voice.phase === 'recording' ? t.colors.danger : t.colors.textFaint }]} />
              <Text variant="callout" style={styles.timer}>
                {formatDuration(voice.durationMs)}
              </Text>
            </View>
          ) : (
            <View style={styles.toolGroup}>
              <IconButton icon="camera-outline" accessibilityLabel="Take a photo" tone="muted" disabled={full} onPress={() => void pickFromCamera().then(take)} />
              <IconButton
                icon="image-outline"
                accessibilityLabel="Add photos"
                tone="muted"
                disabled={full}
                onPress={() => void pickFromLibrary(MAX_ATTACHMENTS - draft.attachments.length).then(take)}
              />
              <IconButton icon="document-outline" accessibilityLabel="Add a PDF" tone="muted" disabled={full} onPress={() => void pickPdf().then(take)} />
            </View>
          )}
          <Pressable
            onPress={() => {
              if (!hold.current) void begin('tap');
            }}
            onLongPress={() => {
              hold.current = true;
              void begin('hold');
            }}
            delayLongPress={350}
            onPressOut={onMicPressOut}
            disabled={(full || busy) && !holding}
            accessibilityRole="button"
            accessibilityLabel="Record a voice note"
            accessibilityHint="Tap to start, or press and hold to record while held"
            accessibilityState={{ disabled: full || busy }}
            style={({ pressed }) => [
              styles.mic,
              holding ? { backgroundColor: t.colors.dangerSoft, borderRadius: 22 } : null,
              { opacity: (full || busy) && !holding ? 0.35 : pressed && !holding ? 0.5 : 1 },
            ]}
          >
            <Icon name={holding ? 'mic' : 'mic-outline'} size={22} color={holding ? t.colors.danger : t.colors.textMuted} />
          </Pressable>
          {holding ? (
            <Text variant="footnote" tone="muted" numberOfLines={1} style={styles.holdHint}>
              Let go to send
            </Text>
          ) : (
            <>
              <View style={styles.spacer} />
              <SendButton enabled={canSend} busy={busy} onPress={onSend} style={styles.sendGap} />
            </>
          )}
        </View>
      )}

      {error ? (
        <Text variant="subhead" tone="danger" style={[styles.error, { paddingHorizontal: t.spacing.lg }]} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
    </Card>
  );
}

function RecordingBar({
  ms,
  starting,
  stopping,
  onCancel,
  onSend,
}: {
  ms: number;
  starting: boolean;
  stopping: boolean;
  onCancel: () => void;
  onSend: () => void;
}) {
  const t = useTheme();
  const label = starting ? 'Getting the microphone ready' : 'Recording';
  return (
    <View style={[styles.tools, { paddingHorizontal: t.spacing.xs, paddingBottom: t.spacing.xs }]} accessibilityLiveRegion="polite">
      <IconButton icon="close" accessibilityLabel="Cancel recording" tone="muted" onPress={onCancel} disabled={starting || stopping} />
      <View style={styles.recInfo} accessible accessibilityLabel={`${label}, ${formatDuration(ms)}`}>
        <View style={[styles.recDot, { backgroundColor: starting ? t.colors.textFaint : t.colors.danger }]} />
        <Text variant="callout" style={styles.timer}>
          {formatDuration(ms)}
        </Text>
        <Text variant="footnote" tone="muted" numberOfLines={1} style={styles.flexShrink}>
          {starting ? 'Starting' : 'Recording'}
        </Text>
      </View>
      <SendButton enabled={!starting && !stopping} onPress={onSend} label="Send voice note" style={styles.sendGap} />
    </View>
  );
}

/** "Photo 1", "Photo 2"... when the box holds more than one photo, so VoiceOver can tell them apart. */
function photoNumber(list: Attachment[], a: Attachment): number | null {
  const photos = list.filter((x) => x.kind === 'photo');
  return a.kind === 'photo' && photos.length > 1 ? photos.indexOf(a) + 1 : null;
}

function AttachmentChip({
  attachment: a,
  photoNumber: n,
  disabled,
  onRemove,
}: {
  attachment: Attachment;
  photoNumber: number | null;
  disabled: boolean;
  onRemove: () => void;
}) {
  const t = useTheme();
  const photo = n ? `Photo ${n}` : 'Photo';
  const name = a.kind === 'voice' ? `Voice note ${formatDuration(a.durationMs ?? 0)}` : a.kind === 'photo' ? photo : a.name;
  return (
    <View
      style={[
        styles.chip,
        {
          backgroundColor: t.colors.surfaceAlt,
          borderRadius: t.radii.sm,
          borderColor: a.error ? t.colors.danger : 'transparent',
        },
      ]}
    >
      <View style={styles.chipInfo} accessible accessibilityLabel={`${name}${a.error ? `. ${a.error}` : ''}`}>
        {a.kind === 'photo' ? (
          <Image source={{ uri: a.uri }} style={[styles.thumb, { borderRadius: 6 }]} contentFit="cover" />
        ) : (
          <View style={[styles.thumb, styles.thumbIcon, { backgroundColor: t.colors.surface, borderRadius: 6 }]}>
            <Icon name={a.kind === 'pdf' ? 'document-text-outline' : 'mic-outline'} size={16} color={t.colors.textMuted} />
          </View>
        )}
        <Text variant="footnote" numberOfLines={1} style={styles.chipName}>
          {name}
        </Text>
        {a.error ? <Icon name="alert-circle" size={14} color={t.colors.danger} /> : null}
      </View>
      <IconButton icon="close" size={16} tone="muted" accessibilityLabel={`Remove ${name}`} onPress={onRemove} disabled={disabled} style={styles.remove} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {},
  chips: { gap: 8 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 6, height: 44, borderWidth: 1, maxWidth: 220 },
  thumb: { width: 32, height: 32 },
  thumbIcon: { alignItems: 'center', justifyContent: 'center' },
  chipName: { flexShrink: 1 },
  remove: { width: 44, height: 44 },
  chipInfo: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 },
  input: { outlineStyle: 'none' } as object,
  tools: { flexDirection: 'row', alignItems: 'center', minHeight: 52 },
  toolGroup: { flexDirection: 'row', alignItems: 'center', minWidth: 132 },
  holdGroup: { gap: 8, paddingLeft: 12 },
  holdHint: { flex: 1, paddingHorizontal: 8 },
  mic: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  spacer: { flex: 1 },
  sendGap: { marginRight: 4 },
  recInfo: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 4 },
  recDot: { width: 10, height: 10, borderRadius: 5 },
  timer: { fontVariant: ['tabular-nums'], fontWeight: '600' },
  flexShrink: { flexShrink: 1 },
  error: { paddingBottom: 12 },
});
