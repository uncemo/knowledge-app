import { useCallback, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/src/api/endpoints';
import { keys } from '@/src/api/hooks';
import { haptics } from '@/src/lib/haptics';
import { toAppError } from '@/src/lib/errors';
import { isOnlyUrl } from '@/src/lib/text';
import { removeSentText, getDraft, removeAttachment, updateAttachment } from './draft';
import type { Attachment } from './types';

export const SEND_COPY = {
  couldNotSave: "Couldn't save. Your text is still in the box.",
  offline: "Can't reach your server. Your text is still in the box.",
  voiceOff: "Voice notes aren't set up on your server yet. Type it instead.",
  storageOff: "File storage isn't set up on your server.",
  uploadOffline: "Couldn't send it. It's still in the box.",
  uploadServer: "The server had a problem. It's still in the box.",
};

/**
 * What Send does: the box is a notebook, not a chat. Attachments go first, one POST
 * /capture/file each, in order; then the text with POST /capture (a lone link as {url}).
 * Each note shows up in Recent right away and is filed in the background.
 * Text and attachments leave the box only once the server returned 2xx; nothing is resent
 * automatically.
 */
export function useSend() {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [boxError, setBoxError] = useState<string | null>(null);
  /** Attachments on their way to the server: they cannot be removed from the box meanwhile. */
  const [sendingIds, setSendingIds] = useState<string[]>([]);
  /** Set when anything in the current send failed, so the caller knows whether it all went. */
  const failed = useRef(false);

  const refreshFeed = useCallback(() => qc.invalidateQueries({ queryKey: keys.entries() }), [qc]);

  /** One attachment. Returns false when the session ended (401). */
  const uploadOne = useCallback(
    async (a: Attachment): Promise<boolean> => {
      updateAttachment(a.id, { error: null });
      try {
        await api.captureFile({ uri: a.uri, name: a.name, type: a.type, file: a.file });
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
          discard = true; // the recording is discarded after that message
        } else if (e.kind === 'notSetUp' || e.kind === 'aiOff') {
          message = SEND_COPY.storageOff;
        } else if (e.kind === 'offline') {
          message = SEND_COPY.uploadOffline;
        } else if (e.kind === 'tooLarge' || e.kind === 'unsupported' || e.kind === 'invalid') {
          message = e.message;
        } else {
          message = SEND_COPY.uploadServer;
        }
        setBoxError(message);
        failed.current = true;
        if (discard) removeAttachment(a.id);
        else updateAttachment(a.id, { error: message });
        return true;
      }
    },
    [refreshFeed],
  );

  /** The text: POST /capture. Returns false when the session ended (401). */
  const saveText = useCallback(
    async (message: string): Promise<boolean> => {
      try {
        await api.capture(isOnlyUrl(message) ? { url: message } : { text: message });
        removeSentText(message);
        void refreshFeed();
        return true;
      } catch (err) {
        const e = toAppError(err);
        if (e.kind === 'auth') return false;
        setBoxError(e.kind === 'invalid' ? e.message : e.kind === 'offline' ? SEND_COPY.offline : SEND_COPY.couldNotSave);
        failed.current = true;
        return true;
      }
    },
    [refreshFeed],
  );

  /** Resolves true when everything in the box was saved. */
  const send = useCallback(async (): Promise<boolean> => {
    if (busy) return false;
    const draft = getDraft();
    const message = draft.text.trim();
    const attachments = draft.attachments;
    if (!message && !attachments.length) return false;
    haptics.impactLight();
    setBusy(true);
    setBoxError(null);
    failed.current = false;
    setSendingIds(attachments.map((a) => a.id));
    try {
      for (const a of attachments) {
        if (!(await uploadOne(a))) return false;
      }
      if (message && !(await saveText(message))) return false;
      return !failed.current;
    } finally {
      setBusy(false);
      setSendingIds([]);
    }
  }, [busy, uploadOne, saveText]);

  /** Send just one attachment (a finished voice note). */
  const sendAttachment = useCallback(
    async (a: Attachment) => {
      if (busy) return;
      haptics.impactLight();
      setBusy(true);
      setBoxError(null);
      setSendingIds([a.id]);
      try {
        await uploadOne(a);
      } finally {
        setBusy(false);
        setSendingIds([]);
      }
    },
    [busy, uploadOne],
  );

  /** The owner changed the box: an old error no longer applies. */
  const clearError = useCallback(() => setBoxError(null), []);

  return { send, sendAttachment, busy, sendingIds, boxError, clearError };
}
