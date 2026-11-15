import { Platform } from 'react-native';
import { File, Paths } from 'expo-file-system';

/**
 * Plain (not secret) values that may be large, such as the draft in the box.
 * A JSON file per key in the app's document folder on iOS, localStorage on web.
 * Every function swallows storage errors: losing a convenience value must never break a screen.
 */
const PREFIX = 'knowledge.';

function fileFor(key: string): File {
  return new File(Paths.document, `${PREFIX}${key.replace(/[^a-zA-Z0-9_.-]/g, '_')}.json`);
}

export async function kvGet<T>(key: string): Promise<T | null> {
  try {
    if (Platform.OS === 'web') {
      const raw = typeof window !== 'undefined' ? window.localStorage.getItem(PREFIX + key) : null;
      return raw == null ? null : (JSON.parse(raw) as T);
    }
    const file = fileFor(key);
    if (!file.exists) return null;
    return JSON.parse(await file.text()) as T;
  } catch {
    return null;
  }
}

export async function kvSet<T>(key: string, value: T): Promise<void> {
  try {
    const raw = JSON.stringify(value);
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined') window.localStorage.setItem(PREFIX + key, raw);
      return;
    }
    const file = fileFor(key);
    if (!file.exists) file.create();
    file.write(raw);
  } catch {
    // Ignored on purpose (see above).
  }
}

export async function kvDelete(key: string): Promise<void> {
  try {
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined') window.localStorage.removeItem(PREFIX + key);
      return;
    }
    const file = fileFor(key);
    if (file.exists) file.delete();
  } catch {
    // Ignored on purpose.
  }
}
