import { Platform } from 'react-native';
import { Directory, File, Paths } from 'expo-file-system';
import { createStore } from '@/src/lib/store';
import { kvGet, kvSet } from '@/src/storage/kv';
import type { Attachment } from './types';

/**
 * The box's draft: text and attachments. Kept in memory (so it survives tab changes) and on
 * the device (debounced 500 ms), restored on launch. Nothing leaves the draft until the
 * server accepted it (DESIGN.md rule 19). On iOS attachments are copied into the app's
 * documents folder so the system cannot clear them while they wait.
 * On web, attachments are blobs and cannot be stored: only the text survives a reload.
 */
export type Draft = { text: string; attachments: Attachment[] };

const KEY = 'home.draft';
export const MAX_ATTACHMENTS = 5;

const store = createStore<Draft>({ text: '', attachments: [] });

export const useDraft = () => store.use();
export const getDraft = () => store.get();

let saveTimer: ReturnType<typeof setTimeout> | null = null;

function persistSoon() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const { text, attachments } = store.get();
    const stored: Draft = {
      text,
      attachments: Platform.OS === 'web' ? [] : attachments.map(({ file: _file, error: _error, ...a }) => a),
    };
    void kvSet(KEY, stored);
  }, 500);
}

function set(next: Draft) {
  store.set(next);
  persistSoon();
}

export function setDraftText(text: string): void {
  set({ ...store.get(), text });
}

export function addAttachments(list: Attachment[]): void {
  const cur = store.get();
  const room = MAX_ATTACHMENTS - cur.attachments.length;
  if (room <= 0 || !list.length) return;
  set({ ...cur, attachments: [...cur.attachments, ...list.slice(0, room)] });
}

export function updateAttachment(id: string, patch: Partial<Attachment>): void {
  const cur = store.get();
  set({ ...cur, attachments: cur.attachments.map((a) => (a.id === id ? { ...a, ...patch } : a)) });
}

/** Take an attachment out of the box (accepted by the server, removed or discarded). */
export function removeAttachment(id: string): void {
  const cur = store.get();
  const gone = cur.attachments.find((a) => a.id === id);
  set({ ...cur, attachments: cur.attachments.filter((a) => a.id !== id) });
  if (gone) dropLocalCopy(gone.uri);
}

/**
 * Take exactly the sent words out of the box. The box stays editable while a message is on
 * its way, so the owner may have typed the next thought after it: keep that. If the sent
 * words are no longer at the start of the box (the owner changed them), leave the box alone.
 */
export function removeSentText(sent: string): void {
  const want = sent.trim();
  const text = store.get().text.replace(/^\s+/, '');
  if (!want || !text.startsWith(want)) return;
  const rest = text.slice(want.length);
  if (rest && !/^\s/.test(rest)) return; // "hello" sent, box now "hellothere": a different message
  set({ ...store.get(), text: rest.trim() });
}

let restoring: Promise<void> | null = null;

/** Read the stored draft once at launch. Never overwrites something already typed. */
export function restoreDraft(): Promise<void> {
  if (!restoring) {
    restoring = (async () => {
      const saved = await kvGet<Draft>(KEY);
      if (!saved) return;
      const cur = store.get();
      const attachments = (saved.attachments ?? []).filter((a) => localFileExists(a.uri)).slice(0, MAX_ATTACHMENTS);
      store.set({
        text: cur.text || (typeof saved.text === 'string' ? saved.text : ''),
        attachments: cur.attachments.length ? cur.attachments : attachments,
      });
    })();
  }
  return restoring;
}

// ---------------------------------------------------------------- local copies (iOS)

function draftsDir(): Directory {
  return new Directory(Paths.document, 'box');
}

function localFileExists(uri: string): boolean {
  if (Platform.OS === 'web') return false;
  try {
    return new File(uri).exists;
  } catch {
    return false;
  }
}

/** iOS: copy a picked or recorded file into the app's own folder. Returns the uri to keep. */
export function keepLocalCopy(uri: string, name: string): string {
  if (Platform.OS === 'web') return uri;
  try {
    const dir = draftsDir();
    if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
    const target = new File(dir, `${Date.now().toString(36)}-${name.replace(/[^a-zA-Z0-9_.-]/g, '_')}`);
    new File(uri).copy(target);
    return target.uri;
  } catch {
    return uri;
  }
}

function dropLocalCopy(uri: string): void {
  if (Platform.OS === 'web') {
    if (uri.startsWith('blob:')) {
      try {
        URL.revokeObjectURL(uri);
      } catch {
        // already gone
      }
    }
    return;
  }
  try {
    if (!uri.startsWith(draftsDir().uri)) return;
    const f = new File(uri);
    if (f.exists) f.delete();
  } catch {
    // Nothing to clean up.
  }
}
