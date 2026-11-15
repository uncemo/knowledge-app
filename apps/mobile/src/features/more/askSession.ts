import type { AskOut, ChatTurn } from '@/src/api';
import { createStore } from '@/src/lib';
import { onSignOut } from '@/src/storage';

/**
 * The Ask conversation for this app session (DESIGN.md 4.8). Kept in memory only: it survives
 * switching tabs, and is cleared by "New conversation", by signing out, and when the app ends.
 * The web switch is here too, so it is off at every launch and never stored.
 */

export type AskTurnState =
  | { status: 'waiting' }
  | { status: 'answered'; out: AskOut }
  /** The question was not answered; it is still in the box. `message` is plain words. */
  | { status: 'failed'; message: string };

export type AskTurn = {
  id: string;
  question: string;
  web: boolean;
  startedAt: number;
} & AskTurnState;

/** Newest first. */
const turns = createStore<AskTurn[]>([]);
const web = createStore(false);

onSignOut(() => {
  turns.set([]);
  web.set(false);
});

export const useAskTurns = () => turns.use();
export const getAskTurns = () => turns.get();
export const useAskWeb = () => web.use();
export const setAskWeb = (on: boolean) => web.set(on);

let seq = 0;

/** Starts a turn. Earlier unanswered (failed) turns are dropped: the question is asked again. */
export function startAskTurn(question: string, useWeb: boolean): string {
  const id = `ask-${Date.now()}-${++seq}`;
  const kept = turns.get().filter((t) => t.status !== 'failed');
  turns.set([{ id, question, web: useWeb, startedAt: Date.now(), status: 'waiting' }, ...kept]);
  return id;
}

export function finishAskTurn(id: string, state: AskTurnState): void {
  turns.set(turns.get().map((t) => (t.id === id ? ({ ...t, ...state } as AskTurn) : t)));
}

export function clearAskTurns(): void {
  turns.set([]);
}

/** Max history items the server takes (AskIn.history max_length 20). */
const HISTORY_MAX = 20;
const CONTENT_MAX = 20_000;

/**
 * History for POST /ask: the answered turns of this session, oldest first, as user + assistant
 * messages, the last 20 messages at most. Empty content is skipped; each is cut to 20,000 chars.
 */
export function askHistory(list: AskTurn[]): ChatTurn[] {
  const out: ChatTurn[] = [];
  for (const t of [...list].reverse()) {
    if (t.status !== 'answered') continue;
    const q = t.question.trim();
    const a = t.out.answer.trim();
    if (!q || !a) continue;
    out.push({ role: 'user', content: q.slice(0, CONTENT_MAX) });
    out.push({ role: 'assistant', content: a.slice(0, CONTENT_MAX) });
  }
  return out.slice(-HISTORY_MAX);
}
