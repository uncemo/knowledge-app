import { useCallback, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/src/api/endpoints';
import { invalidateAfterWrite, invalidateSuggestions, keys } from '@/src/api/hooks';
import { haptics } from '@/src/lib/haptics';
import { setAiUnavailable } from '@/src/lib/aiStatus';
import { toAppError } from '@/src/lib/errors';
import { isOnlyUrl } from '@/src/lib/text';
import { removeSentText, getDraft, removeAttachment, updateAttachment } from './draft';
import { addTurn, agentHistory, getTurns, newId, removeTurn, updateTurn } from './turns';
import type { Attachment, TurnText, TurnUpload } from './types';

export const SEND_COPY = {
  couldNotSave: "Couldn't save. Your text is still in the box.",
  voiceOff: "Voice notes aren't set up on your server yet. Type it instead.",
  storageOff: "File storage isn't set up on your server.",
  uploadOffline: "Couldn't send it. It's still in the box.",
  uploadServer: "The server had a problem. It's still in the box.",
};

const UPLOAD_LABEL: Record<Attachment['kind'], string> = { photo: 'photo', pdf: 'PDF', voice: 'voice note' };
export const uploadLabel = (kind: Attachment['kind']) => UPLOAD_LABEL[kind];

/**
 * What Send does (DESIGN.md 4.1): attachments first, one POST /capture/file each, in order;
 * then the text: a lone link goes to POST /capture {url}; anything else to POST /agent.
 * If the agent is not set up (503) or fails (5xx) the text is saved with POST /capture.
 * On a timeout or no network nothing is sent again automatically.
 * Text and attachments leave the box only once the server returned 2xx.
 */
export function useSend() {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [boxError, setBoxError] = useState<string | null>(null);
  /** Attachments on their way to the server: they cannot be removed from the box meanwhile. */
  const [sendingIds, setSendingIds] = useState<string[]>([]);

  const refreshFeed = useCallback(() => qc.invalidateQueries({ queryKey: keys.entries() }), [qc]);

  /** One attachment. Returns false when the session ended (401). */
  const uploadOne = useCallback(
    async (turnId: string, a: Attachment): Promise<boolean> => {
      const setUpload = (patch: Partial<TurnUpload>) =>
        updateTurn(turnId, (t) => ({ ...t, uploads: t.uploads.map((u) => (u.key === a.id ? { ...u, ...patch } : u)) }));
      updateAttachment(a.id, { error: null });
      try {
        const entry = await api.captureFile({ uri: a.uri, name: a.name, type: a.type, file: a.file });
        setUpload({ state: 'saved', entryId: entry.id });
        removeAttachment(a.id);
        void refreshFeed();
        return true;
      } catch (err) {
        const e = toAppError(err);
        if (e.kind === 'auth') return false;
        let message: string;
        let discard = false;
        if (e.kind === 'notSetUp' && a.kind === 'voice' && (e.detail ?? '').toLowerCase().includes('voice')) {
          message = SEND_COPY.voiceOff;
          discard = true; // DESIGN.md: the recording is discarded after that message
        } else if (e.kind === 'notSetUp' || e.kind === 'aiOff') {
          message = SEND_COPY.storageOff;
        } else if (e.kind === 'offline') {
          message = SEND_COPY.uploadOffline;
        } else if (e.kind === 'tooLarge' || e.kind === 'unsupported' || e.kind === 'invalid') {
          message = e.message;
        } else {
          message = SEND_COPY.uploadServer;
        }
        setUpload({ state: 'failed', message });
        if (discard) removeAttachment(a.id);
        else updateAttachment(a.id, { error: message });
        return true;
      }
    },
    [refreshFeed],
  );

  const setText = (turnId: string, text: TurnText | null) => updateTurn(turnId, (t) => ({ ...t, text }));

  /** POST /capture {text}. Used as the fallback and for "Save as note". */
  const saveAsNote = useCallback(
    async (turnId: string, message: string, reason: 'aiOff' | 'aiError' | 'manual'): Promise<'ok' | 'auth' | 'failed'> => {
      try {
        const entry = await api.capture({ text: message });
        setText(turnId, { type: 'saved', entryId: entry.id, reason });
        removeSentText(message);
        void refreshFeed();
        return 'ok';
      } catch (err) {
        const e = toAppError(err);
        if (e.kind === 'auth') return 'auth';
        setText(turnId, { type: 'failed', message: SEND_COPY.couldNotSave });
        return 'failed';
      }
    },
    [refreshFeed],
  );

  /** A message that is only a link (rule 20). */
  const sendLink = useCallback(
    async (turnId: string, url: string): Promise<'ok' | 'auth' | 'invalid'> => {
      setText(turnId, { type: 'savingLink' });
      try {
        const entry = await api.capture({ url });
        setText(turnId, { type: 'saved', entryId: entry.id, reason: 'link' });
        removeSentText(url);
        void refreshFeed();
        return 'ok';
      } catch (err) {
        const e = toAppError(err);
        if (e.kind === 'auth') return 'auth';
        if (e.kind === 'invalid') {
          setBoxError(e.message);
          return 'invalid';
        }
        setText(turnId, { type: 'failed', message: SEND_COPY.couldNotSave, retry: 'link' });
        return 'ok';
      }
    },
    [refreshFeed],
  );

  /** POST /agent, with the fallback rules. */
  const askAgent = useCallback(
    async (turnId: string, message: string): Promise<'ok' | 'auth' | 'invalid'> => {
      const history = agentHistory(getTurns().filter((t) => t.id !== turnId));
      setText(turnId, { type: 'thinking', startedAt: Date.now() });
      try {
        const out = await api.agent({ message, history, web: false });
        setText(turnId, { type: 'agent', out, decisions: {} });
        removeSentText(message);
        if (out.did.length || out.saved_entry_ids.length) void invalidateAfterWrite(qc);
        else if (out.pending.length) void invalidateSuggestions(qc);
        return 'ok';
      } catch (err) {
        const e = toAppError(err);
        if (e.kind === 'auth') return 'auth';
        if (e.kind === 'invalid') {
          setBoxError(e.message);
          return 'invalid';
        }
        if (e.kind === 'offline') {
          setText(turnId, { type: 'noAnswer' });
          return 'ok';
        }
        // 503 (not set up) or any other server error: keep the words with POST /capture.
        const aiOff = e.status === 503;
        if (aiOff) setAiUnavailable(true);
        const saved = await saveAsNote(turnId, message, aiOff ? 'aiOff' : 'aiError');
        return saved === 'auth' ? 'auth' : 'ok';
      }
    },
    [qc, saveAsNote],
  );

  const send = useCallback(async () => {
    if (busy) return;
    const draft = getDraft();
    const message = draft.text.trim();
    const attachments = draft.attachments;
    if (!message && !attachments.length) return;
    haptics.impactLight();
    setBusy(true);
    setBoxError(null);
    setSendingIds(attachments.map((a) => a.id));
    const turnId = newId();
    addTurn({
      id: turnId,
      createdAt: Date.now(),
      message: message || null,
      uploads: attachments.map((a) => ({ key: a.id, kind: a.kind, state: 'saving' })),
      text: null,
    });
    try {
      for (const a of attachments) {
        const alive = await uploadOne(turnId, a);
        if (!alive) {
          removeTurn(turnId);
          return;
        }
      }
      if (!message) return;
      const result = isOnlyUrl(message) ? await sendLink(turnId, message) : await askAgent(turnId, message);
      if (result === 'auth') {
        removeTurn(turnId);
      } else if (result === 'invalid') {
        // The words stay in the box with the reason under it; drop the empty text part.
        updateTurn(turnId, (t) => ({ ...t, message: null, text: null }));
        const t = getTurns().find((x) => x.id === turnId);
        if (t && !t.uploads.length) removeTurn(turnId);
      }
    } finally {
      setBusy(false);
      setSendingIds([]);
    }
  }, [busy, uploadOne, sendLink, askAgent]);

  /** Send just one attachment (a finished voice note). */
  const sendAttachment = useCallback(
    async (a: Attachment) => {
      if (busy) return;
      haptics.impactLight();
      setBusy(true);
      setSendingIds([a.id]);
      const turnId = newId();
      addTurn({ id: turnId, createdAt: Date.now(), message: null, uploads: [{ key: a.id, kind: a.kind, state: 'saving' }], text: null });
      try {
        const alive = await uploadOne(turnId, a);
        if (!alive) removeTurn(turnId);
      } finally {
        setBusy(false);
        setSendingIds([]);
      }
    },
    [busy, uploadOne],
  );

  /** "Try again" on a turn with no answer, or a link that could not be saved. */
  const retryTurn = useCallback(
    async (turnId: string) => {
      const turn = getTurns().find((t) => t.id === turnId);
      if (!turn?.message || busy) return;
      setBusy(true);
      setBoxError(null);
      try {
        const result = isOnlyUrl(turn.message) ? await sendLink(turnId, turn.message) : await askAgent(turnId, turn.message);
        if (result === 'invalid') setText(turnId, { type: 'failed', message: SEND_COPY.couldNotSave });
      } finally {
        setBusy(false);
      }
    },
    [busy, sendLink, askAgent],
  );

  /** "Save as note" on a turn with no answer. */
  const saveTurnAsNote = useCallback(
    async (turnId: string) => {
      const turn = getTurns().find((t) => t.id === turnId);
      if (!turn?.message || busy) return;
      setBusy(true);
      setText(turnId, { type: 'noAnswer', busy: 'save' });
      try {
        await saveAsNote(turnId, turn.message, 'manual');
      } finally {
        setBusy(false);
      }
    },
    [busy, saveAsNote],
  );

  return { send, sendAttachment, retryTurn, saveTurnAsNote, busy, sendingIds, boxError, setBoxError };
}
