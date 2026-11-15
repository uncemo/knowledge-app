import type { ChatTurn } from '@/src/api/types';
import { createStore } from '@/src/lib/store';
import { onSignOut } from '@/src/storage/session';
import type { Turn } from './types';

/**
 * This conversation on Home: kept in memory until "New conversation", sign out, or the app
 * process ends (DESIGN.md 4.1). Oldest first; the screen shows them newest first.
 */
const store = createStore<Turn[]>([]);

onSignOut(() => store.set([]));

export const useTurns = () => store.use();
export const getTurns = () => store.get();

export function addTurn(turn: Turn): void {
  store.set([...store.get(), turn]);
}

/** Update one turn; a no-op when it is gone (e.g. after "New conversation"). */
export function updateTurn(id: string, update: (turn: Turn) => Turn): void {
  const list = store.get();
  const i = list.findIndex((t) => t.id === id);
  if (i < 0) return;
  const next = list.slice();
  next[i] = update(list[i]);
  store.set(next);
}

export function removeTurn(id: string): void {
  store.set(store.get().filter((t) => t.id !== id));
}

export function clearTurns(): void {
  store.set([]);
}

const MAX_MESSAGES = 20;
const MAX_CHARS = 20_000;

/**
 * History for POST /agent: the last 20 messages from turns that reached the agent (fallback
 * and link turns are left out). Assistant content = reply, "Done: ..." when it did something,
 * and the owner's yes/no on its pending requests. Empty messages are skipped.
 */
export function agentHistory(turns: Turn[]): ChatTurn[] {
  const out: ChatTurn[] = [];
  for (const t of turns) {
    if (t.text?.type !== 'agent' || !t.message) continue;
    const { out: reply, decisions } = t.text;
    out.push({ role: 'user', content: t.message.slice(0, MAX_CHARS) });
    let content = reply.reply.trim();
    if (reply.did.length) content += `\n\nDone: ${reply.did.join('; ')}`;
    for (const p of reply.pending) {
      const d = decisions[p.id];
      if (d) content += `\n\n${d === 'yes' ? '(The owner said yes.)' : '(The owner said no.)'}`;
    }
    content = content.trim();
    if (content) out.push({ role: 'assistant', content: content.slice(0, MAX_CHARS) });
  }
  return out.slice(-MAX_MESSAGES);
}

let counter = 0;
export function newId(prefix = 't'): string {
  counter += 1;
  return `${prefix}${Date.now().toString(36)}${counter}`;
}
