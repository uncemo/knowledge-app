import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import {
  AudioQuality,
  IOSOutputFormat,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
  type RecordingOptions,
} from 'expo-audio';
import { keepLocalCopy } from './draft';
import { newId } from './turns';
import type { Attachment } from './types';

/** AAC .m4a, mono, 64 kbps (DESIGN.md 4.1). The web build records what the browser can. */
const VOICE_OPTIONS: RecordingOptions = {
  extension: '.m4a',
  sampleRate: 44100,
  numberOfChannels: 1,
  bitRate: 64000,
  android: { outputFormat: 'mpeg4', audioEncoder: 'aac' },
  ios: { outputFormat: IOSOutputFormat.MPEG4AAC, audioQuality: AudioQuality.MEDIUM },
  web: { bitsPerSecond: 64000 },
};

export const MAX_RECORDING_MS = 10 * 60_000;
export const MIN_HOLD_MS = 1_000;

export type VoicePhase = 'idle' | 'starting' | 'recording' | 'stopping';
export type VoiceMode = 'tap' | 'hold';

export const MIC_OFF_TEXT = 'Microphone access is off. Turn it on in Settings.';

/**
 * Recording a voice note. `start` asks for the microphone the first time (denied: returns
 * false, no retry loop); `finish` stops and returns the note as an attachment; `cancel`
 * throws the recording away.
 */
export function useVoiceNote() {
  const recorder = useAudioRecorder(VOICE_OPTIONS);
  const status = useAudioRecorderState(recorder, 250);
  const [phase, setPhase] = useState<VoicePhase>('idle');
  const [mode, setMode] = useState<VoiceMode>('tap');
  const startedAt = useRef(0);
  const [elapsed, setElapsed] = useState(0);

  // The recorder's own clock, with a local fallback while it warms up.
  useEffect(() => {
    if (phase !== 'recording') return;
    const t = setInterval(() => setElapsed(Date.now() - startedAt.current), 250);
    return () => clearInterval(t);
  }, [phase]);
  const durationMs = phase === 'recording' ? Math.max(status.durationMillis || 0, elapsed) : 0;

  const release = useCallback(async () => {
    try {
      await setAudioModeAsync({ allowsRecording: false });
    } catch {
      // not important
    }
  }, []);

  /** Returns 'ok', 'denied' or 'failed'. */
  const start = useCallback(
    async (how: VoiceMode): Promise<'ok' | 'denied' | 'failed'> => {
      if (phase !== 'idle') return 'failed';
      setPhase('starting');
      setMode(how);
      try {
        const perm = await requestRecordingPermissionsAsync();
        if (!perm.granted) {
          setPhase('idle');
          return 'denied';
        }
        await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
        await recorder.prepareToRecordAsync();
        recorder.record();
        startedAt.current = Date.now();
        setElapsed(0);
        setPhase('recording');
        return 'ok';
      } catch {
        setPhase('idle');
        void release();
        return 'failed';
      }
    },
    [phase, recorder, release],
  );

  const stop = useCallback(async (): Promise<{ uri: string | null; ms: number }> => {
    const ms = Date.now() - startedAt.current;
    setPhase('stopping');
    try {
      await recorder.stop();
    } catch {
      // stopping a recorder that already stopped
    }
    void release();
    const uri = recorder.uri ?? recorder.getStatus().url ?? null;
    setPhase('idle');
    return { uri, ms };
  }, [recorder, release]);

  /** Stop and hand back the note (null when it was too short or nothing was recorded). */
  const finish = useCallback(
    async (minMs = 0): Promise<Attachment | null | 'tooShort'> => {
      const { uri, ms } = await stop();
      if (ms < minMs) return 'tooShort';
      if (!uri) return null;
      const web = Platform.OS === 'web';
      const name = web ? 'note.webm' : 'note.m4a';
      return {
        id: newId('a'),
        kind: 'voice',
        uri: keepLocalCopy(uri, name),
        name,
        type: web ? 'audio/webm' : 'audio/m4a',
        durationMs: ms,
      };
    },
    [stop],
  );

  const cancel = useCallback(async () => {
    await stop();
  }, [stop]);

  return { phase, mode, durationMs, start, finish, cancel };
}

/** 72000 -> "1:12". */
export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
