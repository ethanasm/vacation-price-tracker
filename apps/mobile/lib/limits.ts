/**
 * Per-user daily cost caps, as the clients see them. The API answers with
 * problem+json (`type` ends in one of the slugs below) or, mid-conversation,
 * with a chat stream error chunk whose `code` is `daily_limit_reached`. This
 * module turns those into the words and reset time the UI shows. Kept in step
 * with apps/web/src/lib/limits.ts.
 *
 * API errors are read by shape (the fields of `ApiError` in ./api/errors), so
 * this module imports nothing and node:test covers it directly.
 */

/** The fields of an `ApiError` this module reads. */
interface ProblemError {
  status?: unknown;
  type?: unknown;
  detail?: unknown;
  retryAfter?: unknown;
}

function asProblemError(err: unknown): ProblemError | null {
  return err instanceof Error ? (err as ProblemError) : null;
}

export const DAILY_LIMIT_CODE = 'daily_limit_reached';

const DAILY_LIMIT = 'daily-limit-reached';
/** A plan's allowance for the whole period, which can take weeks to come back. */
const PLAN_LIMIT = 'allowance-used-up';
const REFRESH_COOLDOWN = 'refresh-cooldown';
const FEATURE_DISABLED = 'feature-disabled';
const METER_UNAVAILABLE = 'meter-unavailable';

const DEFAULT_ASSISTANT_LIMIT = "You've reached today's assistant limit.";
const PRICE_CHECK_LIMIT =
  "You've reached today's price check limit. Prices still update on the daily schedule.";

/** The last path segment of a problem `type` URI (`refresh-cooldown`), or null. */
export function problemSlug(type: unknown): string | null {
  if (typeof type !== 'string' || !type) return null;
  return type.slice(type.lastIndexOf('/') + 1) || null;
}

/** Today's limit or the plan's: the clients treat them alike, apart from when they reset. */
function isUsedUp(type: unknown): boolean {
  const slug = problemSlug(type);
  return slug === DAILY_LIMIT || slug === PLAN_LIMIT;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

function seconds(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/** The next UTC midnight after `now` (epoch ms): when the daily caps reset. */
export function nextUtcMidnight(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

/** When a cap lifts (epoch ms): `retryAfter` seconds from now, else UTC midnight. */
export function resetAtFrom(retryAfter: unknown, now: number): number {
  const s = seconds(retryAfter);
  return s === null ? nextUtcMidnight(now) : now + s * 1000;
}

/** A local clock time such as '4:00 PM', rounded to the minute. */
export function formatClock(at: number, opts: { locale?: string; timeZone?: string } = {}): string {
  const rounded = Math.round(at / 60_000) * 60_000;
  return new Date(rounded)
    .toLocaleTimeString(opts.locale, { hour: 'numeric', minute: '2-digit', timeZone: opts.timeZone })
    .replace(/[  ]/g, ' ');
}

/** 'Resets at 4:00 PM.', or 'Resets on January 14.' when that is more than a day away. */
export function formatResetTime(
  resetAt: number,
  opts: { locale?: string; timeZone?: string; now?: number } = {},
): string {
  if (!isDaysAway(resetAt, opts.now)) return `Resets at ${formatClock(resetAt, opts)}.`;
  const date = new Date(resetAt).toLocaleDateString(opts.locale, {
    month: 'long',
    day: 'numeric',
    timeZone: opts.timeZone,
  });
  return `Resets on ${date}.`;
}

function isDaysAway(at: number, now: number = Date.now()): boolean {
  return at - now > 24 * 3_600_000;
}

/** The notice's heading. */
export function limitTitle(limit: DailyLimit, now?: number): string {
  return isDaysAway(limit.resetAt, now) ? 'Plan limit reached' : 'Daily limit reached';
}

/** How long to wait before clearing a limit, in ms. Timers can't be set further ahead than this caps it. */
export function limitTimeout(limit: DailyLimit, now: number = Date.now()): number {
  return Math.min(Math.max(0, limit.resetAt - now), 2 ** 31 - 1);
}

/** The daily assistant limit: the server's sentence and when it lifts. */
export interface DailyLimit {
  message: string;
  /** Epoch ms. */
  resetAt: number;
}

/** The daily assistant limit as an error (a chat stream error chunk that carries the code). */
export class DailyLimitError extends Error {
  retryAfter: number | null;

  constructor(message: string | null | undefined, retryAfter?: unknown) {
    super(message || DEFAULT_ASSISTANT_LIMIT);
    this.name = 'DailyLimitError';
    this.retryAfter = seconds(retryAfter);
  }
}

/** A problem body, as a DailyLimitError when it is the 429 daily limit. */
export function dailyLimitFromProblem(status: number, body: unknown): DailyLimitError | null {
  if (status !== 429 || typeof body !== 'object' || body === null) return null;
  const problem = body as { type?: unknown; detail?: unknown; retry_after?: unknown };
  if (!isUsedUp(problem.type)) return null;
  return new DailyLimitError(text(problem.detail), problem.retry_after);
}

/** The error for a chat stream `error` chunk: a DailyLimitError when its code says so. */
export function errorFromChunk(chunk: { error: string; code?: string | null; retry_after?: number | null }): Error {
  return chunk.code === DAILY_LIMIT_CODE
    ? new DailyLimitError(chunk.error, chunk.retry_after)
    : new Error(chunk.error);
}

/** The daily limit a thrown error stands for, or null for any other failure. */
export function dailyLimitFromError(err: unknown, now: number = Date.now()): DailyLimit | null {
  if (err instanceof DailyLimitError) {
    return { message: err.message, resetAt: resetAtFrom(err.retryAfter, now) };
  }
  const problem = asProblemError(err);
  if (problem?.status === 429 && isUsedUp(problem.type)) {
    return { message: text(problem.detail) ?? DEFAULT_ASSISTANT_LIMIT, resetAt: resetAtFrom(problem.retryAfter, now) };
  }
  return null;
}

/** The notice text: the server's sentence plus the local reset time. */
export function formatDailyLimit(limit: DailyLimit, opts?: { locale?: string; timeZone?: string; now?: number }): string {
  return `${limit.message} ${formatResetTime(limit.resetAt, opts)}`;
}

/**
 * The server's sentence when a feature is switched off or usage metering is
 * down (503 feature-disabled / meter-unavailable), else null.
 */
export function unavailableDetail(err: unknown): string | null {
  const problem = asProblemError(err);
  const slug = problemSlug(problem?.type);
  return slug === FEATURE_DISABLED || slug === METER_UNAVAILABLE ? text(problem?.detail) : null;
}

export interface RefreshErrorCopy {
  title: string;
  message: string;
}

/**
 * Specific words for a manual refresh the API turned away: the daily price
 * check limit, the per-trip cooldown, or a switched-off or unmetered feature.
 * Null for any other failure, which keeps the caller's generic message.
 */
export function refreshErrorCopy(
  err: unknown,
  now: number = Date.now(),
  opts?: { locale?: string; timeZone?: string },
): RefreshErrorCopy | null {
  const problem = asProblemError(err);
  if (!problem) return null;
  switch (problemSlug(problem.type)) {
    case DAILY_LIMIT:
      return {
        title: 'Daily limit reached',
        message: `${PRICE_CHECK_LIMIT} ${formatResetTime(resetAtFrom(problem.retryAfter, now), { ...opts, now })}`,
      };
    case PLAN_LIMIT:
      return {
        title: 'Plan limit reached',
        message: `${text(problem.detail) ?? PRICE_CHECK_LIMIT} ${formatResetTime(resetAtFrom(problem.retryAfter, now), { ...opts, now })}`,
      };
    case REFRESH_COOLDOWN: {
      const wait = seconds(problem.retryAfter);
      const when = wait === null ? 'in a little while' : `in about ${Math.max(1, Math.ceil(wait / 60))} min`;
      return { title: 'Refreshed recently', message: `This trip was refreshed recently. Try again ${when}.` };
    }
    default: {
      const detail = unavailableDetail(err);
      return detail ? { title: 'Refresh unavailable', message: detail } : null;
    }
  }
}
