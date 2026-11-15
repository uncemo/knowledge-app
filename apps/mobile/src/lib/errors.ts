import { isApiError } from '@/src/api/errors';

export type AppErrorKind =
  | 'offline'
  | 'auth'
  | 'notFound'
  | 'conflict'
  | 'tooLarge'
  | 'unsupported'
  | 'invalid'
  | 'aiOff'
  /** 503 for voice notes or file storage (not the assistant). */
  | 'notSetUp'
  | 'server';

export type AppError = {
  kind: AppErrorKind;
  /** Plain words, safe to show. */
  message: string;
  status: number;
  /** The server's string detail, when it sent one. */
  detail: string | null;
  timedOut: boolean;
};

export const ERROR_COPY = {
  offline: { title: "Can't reach your server.", body: 'Check your connection, then try again.' },
  server: { title: 'The server had a problem.', body: 'Try again in a moment.' },
  notFound: { title: 'This page no longer exists.', body: 'It may have been merged or deleted.' },
  invalid: { title: 'Something went wrong on our side.', body: 'Nothing was lost.' },
  unsupported: { title: 'This kind of file cannot be saved.', body: 'Send a photo, a PDF or a voice note.' },
  aiOff: { title: "The assistant isn't set up on your server yet.", body: '' },
  voiceOff: { title: "Voice notes aren't set up on your server yet.", body: 'Type it instead.' },
  storageOff: { title: "File storage isn't set up on your server.", body: '' },
  auth: { title: "Your token wasn't accepted.", body: 'Enter it again.' },
} as const;

/** Any thrown value -> a kind and a message in plain words (never a status code or exception name). */
export function toAppError(err: unknown): AppError {
  if (!isApiError(err)) {
    return { kind: 'server', message: ERROR_COPY.server.title, status: 0, detail: null, timedOut: false };
  }
  const base = { status: err.status, detail: err.detail, timedOut: err.timedOut };
  const s = err.status;
  if (s === 0) return { ...base, kind: 'offline', message: ERROR_COPY.offline.title };
  if (s === 401) return { ...base, kind: 'auth', message: ERROR_COPY.auth.title };
  if (s === 404) return { ...base, kind: 'notFound', message: ERROR_COPY.notFound.title };
  if (s === 409) return { ...base, kind: 'conflict', message: err.detail ?? "This can't be done any more." };
  if (s === 413) return { ...base, kind: 'tooLarge', message: err.detail ?? 'This file is too large.' };
  if (s === 415)
    return { ...base, kind: 'unsupported', message: `${ERROR_COPY.unsupported.title} ${ERROR_COPY.unsupported.body}` };
  if (s === 422)
    return {
      ...base,
      kind: 'invalid',
      message: err.detail ?? `${ERROR_COPY.invalid.title} ${ERROR_COPY.invalid.body}`,
    };
  if (s === 503) {
    const d = (err.detail ?? '').toLowerCase();
    if (d.includes('voice')) return { ...base, kind: 'notSetUp', message: ERROR_COPY.voiceOff.title };
    if (d.includes('storage')) return { ...base, kind: 'notSetUp', message: ERROR_COPY.storageOff.title };
    return { ...base, kind: 'aiOff', message: ERROR_COPY.aiOff.title };
  }
  return { ...base, kind: 'server', message: `${ERROR_COPY.server.title} ${ERROR_COPY.server.body}` };
}
