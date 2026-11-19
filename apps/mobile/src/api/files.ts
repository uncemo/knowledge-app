import { Platform } from 'react-native';
import { Directory, File, Paths } from 'expo-file-system';
import { fetchFileObjectUrl, fileUrl, freshAuthHeaders, notifyUnauthorized, TIMEOUTS } from './client';
import { ApiError } from './errors';

export { authHeaders, authImageSource, fetchFileObjectUrl, fileUrl } from './client';

/**
 * Native only: download an entry's file (with the token) into the cache folder and return the
 * local file:// URI, for a WebView (PDF) or the share sheet. Reuses an earlier download.
 * On web use fetchFileObjectUrl instead.
 */
export async function downloadEntryFile(entryId: string, fileName = 'original'): Promise<string> {
  if (Platform.OS === 'web') return fetchFileObjectUrl(entryId);
  const dir = new Directory(Paths.cache, 'files', entryId);
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  const target = new File(dir, fileName);
  if (target.exists && (target.size ?? 0) > 0) return target.uri;
  const headers = await freshAuthHeaders(`/entries/${entryId}/file`);
  try {
    const out = await File.downloadFileAsync(fileUrl(entryId), target, { headers, idempotent: true });
    return out.uri;
  } catch (err) {
    // downloadFileAsync does not expose the status; ask the server what went wrong.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUTS.read);
    const res = await fetch(fileUrl(entryId), { method: 'GET', headers, signal: controller.signal })
      .catch(() => null)
      .finally(() => clearTimeout(timer));
    if (!res) throw new ApiError({ status: 0, path: `/entries/${entryId}/file`, message: String(err) });
    // The session ended: send the owner to Setup, as every other request does.
    if (res.status === 401) notifyUnauthorized();
    let detail: string | null = null;
    try {
      const body = (await res.json()) as { detail?: unknown };
      detail = typeof body.detail === 'string' ? body.detail : null;
    } catch {
      // not JSON
    }
    throw new ApiError({ status: res.ok ? 500 : res.status, detail, path: `/entries/${entryId}/file` });
  }
}
