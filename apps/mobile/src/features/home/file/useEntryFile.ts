import { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import { downloadEntryFile, fetchFileObjectUrl } from '@/src/api';

export type EntryFileState =
  | { status: 'loading' }
  | { status: 'ready'; uri: string }
  | { status: 'error'; error: unknown };

/**
 * An entry's original file, fetched with the token (rule 24): on iOS downloaded into the
 * cache folder (reused next time, and shareable); on web a blob URL, revoked on unmount.
 */
export function useEntryFile(entryId: string | undefined, fileName: string | null, attempt: number): EntryFileState {
  const [state, setState] = useState<{ key: string; value: EntryFileState } | null>(null);
  const key = `${entryId}|${fileName}|${attempt}`;

  useEffect(() => {
    if (!entryId || !fileName) return;
    let alive = true;
    let objectUrl: string | null = null;
    const controller = new AbortController();
    const load =
      Platform.OS === 'web' ? fetchFileObjectUrl(entryId, controller.signal) : downloadEntryFile(entryId, fileName);
    load
      .then((uri) => {
        if (Platform.OS === 'web') objectUrl = uri;
        if (alive) setState({ key, value: { status: 'ready', uri } });
        else if (objectUrl) URL.revokeObjectURL(objectUrl);
      })
      .catch((error: unknown) => {
        if (alive) setState({ key, value: { status: 'error', error } });
      });
    return () => {
      alive = false;
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [entryId, fileName, key]);

  return state?.key === key ? state.value : { status: 'loading' };
}
