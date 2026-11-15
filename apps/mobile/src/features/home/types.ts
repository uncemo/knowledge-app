import type { AgentOut } from '@/src/api/types';

/** Something waiting in the box to be sent with POST /capture/file. */
export type Attachment = {
  id: string;
  kind: 'photo' | 'pdf' | 'voice';
  /** file:// on iOS (a copy the app owns), blob: or data: on web. */
  uri: string;
  name: string;
  /** Content type sent to the server ("image/jpeg", "application/pdf", "audio/m4a"). */
  type: string;
  /** Web only: the picked file itself. Never stored. */
  file?: Blob;
  /** Voice notes: length, for the chip. */
  durationMs?: number;
  /** Why the last try did not go through (plain words). Cleared on the next try. */
  error?: string | null;
};

/** One attachment's journey inside a turn. */
export type TurnUpload = {
  key: string;
  kind: Attachment['kind'];
  state: 'saving' | 'saved' | 'failed';
  entryId?: string;
  message?: string;
};

export type Decision = 'yes' | 'no';

/** What happened to the text part of a send. */
export type TurnText =
  /** POST /agent is running. */
  | { type: 'thinking'; startedAt: number }
  /** The agent answered. `decisions` = the owner's answers to its pending requests. */
  | { type: 'agent'; out: AgentOut; decisions: Record<string, Decision> }
  /** No answer (timeout / network). Nothing was sent again automatically. */
  | { type: 'noAnswer'; busy?: 'retry' | 'save' }
  /** Saved with POST /capture: a link, the fallback after the agent failed, or "Save as note". */
  | { type: 'saved'; entryId: string; reason: 'link' | 'aiOff' | 'aiError' | 'manual' }
  /** A link is being saved. */
  | { type: 'savingLink' }
  /** Could not be saved at all; the text is still in the box. */
  | { type: 'failed'; message: string; retry?: 'link' };

export type Turn = {
  id: string;
  createdAt: number;
  /** What the owner typed (trimmed), when there was text. */
  message: string | null;
  uploads: TurnUpload[];
  text: TurnText | null;
};
