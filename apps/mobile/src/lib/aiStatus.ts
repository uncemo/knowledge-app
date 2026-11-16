import { kvGet, kvSet } from '@/src/storage/kv';
import { createStore } from './store';

/**
 * Whether the assistant is known to be not set up on the server. Set by any 503 from an AI
 * endpoint (and by Home when /agent falls back to /capture), cleared by any 2xx from one.
 * Kept on the device too, so after a restart the app still knows (and waiting notes do not
 * claim they are about to be filed). If GET /health reports `ai`, that wins (see checkAiStatus).
 */
const KEY = 'ai.off';
const store = createStore(false);
/** Something this session already said; a slower restore must not overwrite it. */
let known = false;

export const setAiUnavailable = (off: boolean) => {
  known = true;
  if (store.get() === off) return;
  store.set(off);
  void kvSet(KEY, off);
};
export const isAiUnavailable = () => store.get();

let restoring: Promise<void> | null = null;

/** Read the stored flag once at launch. */
export function loadAiStatus(): Promise<void> {
  if (!restoring) {
    restoring = (async () => {
      const saved = await kvGet<boolean>(KEY);
      if (typeof saved === 'boolean' && !known) store.set(saved);
    })();
  }
  return restoring;
}

/** A /health body that says whether the assistant is set up (newer servers add `ai`). */
export function applyHealth(health: { ai?: unknown } | null | undefined): void {
  if (health && typeof health.ai === 'boolean') setAiUnavailable(!health.ai);
}

/** `true` when the assistant is known to be not set up. Show the AI banner then. */
export function useAiStatus(): { unavailable: boolean } {
  return { unavailable: store.use() };
}

/** Exact copy for the banner (DESIGN.md 4). */
export const AI_OFF_TEXT = "Notes can't be filed yet: the AI isn't set up on your server.";

/** A note waiting longer than this is not "about to be filed": the assistant is not getting to it. */
export const LONG_WAIT_MS = 10 * 60_000;
