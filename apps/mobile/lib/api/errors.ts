/** Error classes mirroring apps/web/src/lib/api.ts so call-sites read alike. */

export class AuthError extends Error {
  constructor(message = 'Authentication failed') {
    super(message);
    this.name = 'AuthError';
  }
}

/** Extra problem-details members the cost-cap errors carry. */
export interface ProblemExtras {
  /** Which daily allowance ran out: `assistant` or `price_checks`. */
  limit?: string;
  /** Seconds until the caller may try again. */
  retryAfter?: number;
  /** A full plan that pausing one of the user's trips would make room in. */
  pausingHelps?: boolean;
}

export class ApiError extends Error {
  status: number;
  detail: string;
  /** The problem-details `type` URI, when the server sent one. */
  type?: string;
  limit?: string;
  retryAfter?: number;
  pausingHelps: boolean;
  constructor(status: number, message: string, detail?: string, type?: string, extras?: ProblemExtras) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail ?? message;
    this.type = type;
    this.limit = extras?.limit;
    this.retryAfter = extras?.retryAfter;
    this.pausingHelps = extras?.pausingHelps ?? false;
  }
}

/**
 * Whether `err` is an API error of the given problem type, by the slug that
 * ends its `type` URI (`side-bought` for `.../problems/side-bought`). Tells
 * apart failures that share a status, such as a duplicate name and a bought
 * side, both 409.
 */
export function isProblem(err: unknown, slug: string): boolean {
  return err instanceof ApiError && (err.type?.endsWith(`/${slug}`) ?? false);
}

/**
 * A transport-level failure (offline, DNS, TLS, connection reset) — distinct
 * from AuthError so a "signed-out on AuthError" handler doesn't force sign-out
 * on a transient connectivity blip. The request never reached an auth verdict.
 */
export class NetworkError extends Error {
  constructor(message = 'Unable to connect to server') {
    super(message);
    this.name = 'NetworkError';
  }
}
