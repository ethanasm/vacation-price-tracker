/** Error classes mirroring apps/web/src/lib/api.ts so call-sites read alike. */

export class AuthError extends Error {
  constructor(message = 'Authentication failed') {
    super(message);
    this.name = 'AuthError';
  }
}

export class ApiError extends Error {
  status: number;
  detail: string;
  /** The problem-details `type` URI, when the server sent one. */
  type?: string;
  constructor(status: number, message: string, detail?: string, type?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail ?? message;
    this.type = type;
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
