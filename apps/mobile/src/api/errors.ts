/** A failed request, with the server's plain-English `detail` when it sent one. */
export class ApiError extends Error {
  /** HTTP status; 0 = the request never got an answer (offline, timeout). */
  readonly status: number;
  /** The server's `detail` when it is a string (safe to show). Null for 422 arrays and non-JSON. */
  readonly detail: string | null;
  /** The raw `detail` (may be the 422 validation array). For logs only. */
  readonly rawDetail: unknown;
  readonly timedOut: boolean;
  readonly path: string;

  constructor(opts: { status: number; detail?: string | null; rawDetail?: unknown; timedOut?: boolean; path: string; message?: string }) {
    super(opts.message ?? opts.detail ?? `Request failed (${opts.status})`);
    this.name = 'ApiError';
    this.status = opts.status;
    this.detail = opts.detail ?? null;
    this.rawDetail = opts.rawDetail;
    this.timedOut = opts.timedOut ?? false;
    this.path = opts.path;
  }

  get isNetwork(): boolean {
    return this.status === 0;
  }
}

export function isApiError(err: unknown): err is ApiError {
  return err instanceof ApiError;
}
