import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from '../api/errors';
import {
  DailyLimitError,
  dailyLimitFromError,
  dailyLimitFromProblem,
  errorFromChunk,
  formatClock,
  formatDailyLimit,
  formatResetTime,
  limitTimeout,
  limitTitle,
  nextUtcMidnight,
  problemSlug,
  refreshErrorCopy,
  resetAtFrom,
  unavailableDetail,
} from '../limits';

const PROBLEMS = 'https://vacation-price-tracker.dev/problems';
const LA = { locale: 'en-US', timeZone: 'America/Los_Angeles' };
// 2026-12-12 20:00:00 UTC: noon in Los Angeles, four hours before UTC midnight.
const NOW = Date.UTC(2026, 11, 12, 20, 0, 0);
const FOUR_HOURS = 4 * 60 * 60;
const MIDNIGHT = Date.UTC(2026, 11, 13);

describe('problemSlug', () => {
  it('returns the last path segment of a problem type', () => {
    assert.equal(problemSlug(`${PROBLEMS}/refresh-cooldown`), 'refresh-cooldown');
  });

  it('returns null when there is no usable type', () => {
    assert.equal(problemSlug(undefined), null);
    assert.equal(problemSlug(''), null);
    assert.equal(problemSlug(`${PROBLEMS}/`), null);
    assert.equal(problemSlug(42), null);
  });
});

describe('reset time', () => {
  it('adds retry_after seconds to now', () => {
    assert.equal(resetAtFrom(90, NOW), NOW + 90_000);
  });

  it('falls back to the next UTC midnight without a usable retry_after', () => {
    assert.equal(nextUtcMidnight(NOW), MIDNIGHT);
    assert.equal(resetAtFrom(undefined, NOW), MIDNIGHT);
    assert.equal(resetAtFrom(null, NOW), MIDNIGHT);
    assert.equal(resetAtFrom(-5, NOW), MIDNIGHT);
    assert.equal(resetAtFrom(Number.NaN, NOW), MIDNIGHT);
  });

  it('formats the local clock time, rounded to the minute', () => {
    assert.equal(formatClock(NOW + FOUR_HOURS * 1000, LA), '4:00 PM');
    // 0.4s short of the minute still reads as the minute.
    assert.equal(formatClock(NOW + FOUR_HOURS * 1000 - 400, LA), '4:00 PM');
    assert.equal(formatResetTime(NOW + FOUR_HOURS * 1000, { ...LA, now: NOW }), 'Resets at 4:00 PM.');
  });

  it("formats in the runtime's own zone by default", () => {
    assert.match(formatResetTime(NOW), /^Resets at \d{1,2}[:.]\d{2}.*\.$/);
  });
});

describe('daily assistant limit', () => {
  const body = {
    type: `${PROBLEMS}/daily-limit-reached`,
    title: 'Daily limit reached',
    status: 429,
    detail: "You've reached today's assistant limit. It resets at midnight UTC.",
    limit: 'assistant',
    retry_after: FOUR_HOURS,
  };

  it('reads the 429 problem body', () => {
    const err = dailyLimitFromProblem(429, body);
    assert.ok(err instanceof DailyLimitError);
    assert.equal(err.message, body.detail);
    assert.equal(err.retryAfter, FOUR_HOURS);
  });

  it('ignores other statuses, other problems and non-objects', () => {
    assert.equal(dailyLimitFromProblem(503, body), null);
    assert.equal(dailyLimitFromProblem(429, { ...body, type: `${PROBLEMS}/refresh-cooldown` }), null);
    assert.equal(dailyLimitFromProblem(429, null), null);
    assert.equal(dailyLimitFromProblem(429, 'nope'), null);
  });

  it('uses a default sentence when the body has no detail', () => {
    const err = dailyLimitFromProblem(429, { type: body.type });
    assert.equal(err?.message, "You've reached today's assistant limit.");
    assert.equal(err?.retryAfter, null);
  });

  it('turns a daily_limit_reached stream chunk into a DailyLimitError', () => {
    const err = errorFromChunk({ error: 'Out for today.', code: 'daily_limit_reached', retry_after: 60 });
    assert.ok(err instanceof DailyLimitError);
    assert.equal(err.retryAfter, 60);
  });

  it('leaves an ordinary stream error as a plain Error', () => {
    const err = errorFromChunk({ error: 'Server error', code: null, retry_after: null });
    assert.ok(!(err instanceof DailyLimitError));
    assert.equal(err.message, 'Server error');
  });

  it('reads the limit from a DailyLimitError', () => {
    const limit = dailyLimitFromError(new DailyLimitError('Out for today.', FOUR_HOURS), NOW);
    assert.deepEqual(limit, { message: 'Out for today.', resetAt: NOW + FOUR_HOURS * 1000 });
    assert.equal(limit && formatDailyLimit(limit, { ...LA, now: NOW }), 'Out for today. Resets at 4:00 PM.');
  });

  it('reads the limit from an ApiError (the 429 before the stream starts)', () => {
    const err = new ApiError(429, 'Daily limit reached', body.detail, body.type, {
      limit: 'assistant',
      retryAfter: FOUR_HOURS,
    });
    assert.deepEqual(dailyLimitFromError(err, NOW), { message: body.detail, resetAt: NOW + FOUR_HOURS * 1000 });
  });

  it('resets at UTC midnight when the error carries no retry_after', () => {
    const err = new ApiError(429, 'Daily limit reached', body.detail, body.type);
    assert.equal(dailyLimitFromError(err, NOW)?.resetAt, MIDNIGHT);
  });

  it('uses a default sentence when the error carries no detail', () => {
    const err = Object.assign(new Error('x'), { status: 429, type: body.type });
    assert.equal(dailyLimitFromError(err, NOW)?.message, "You've reached today's assistant limit.");
  });

  it('is null for any other failure', () => {
    assert.equal(dailyLimitFromError(new Error('boom')), null);
    assert.equal(dailyLimitFromError(new ApiError(429, 'Slow down', 'Too many requests')), null);
    assert.equal(dailyLimitFromError(new ApiError(503, 'Off', 'Off', `${PROBLEMS}/feature-disabled`)), null);
    assert.equal(dailyLimitFromError('nope'), null);
  });
});

describe('unavailableDetail', () => {
  it("returns the server's sentence for a disabled or unmetered feature", () => {
    const off = new ApiError(503, 'Feature disabled', 'The assistant is turned off right now.', `${PROBLEMS}/feature-disabled`);
    assert.equal(unavailableDetail(off), 'The assistant is turned off right now.');
    const meter = new ApiError(
      503,
      'Meter unavailable',
      'Usage metering is unavailable. Try again shortly.',
      `${PROBLEMS}/meter-unavailable`,
    );
    assert.equal(unavailableDetail(meter), 'Usage metering is unavailable. Try again shortly.');
  });

  it('is null for anything else', () => {
    assert.equal(unavailableDetail(new ApiError(500, 'Server error', 'boom')), null);
    assert.equal(unavailableDetail(new Error('boom')), null);
    assert.equal(unavailableDetail(null), null);
  });
});

describe('refreshErrorCopy', () => {
  it('names the daily price check limit and its reset time', () => {
    const err = new ApiError(429, 'Daily limit reached', 'server words', `${PROBLEMS}/daily-limit-reached`, {
      limit: 'price_checks',
      retryAfter: FOUR_HOURS,
    });
    assert.deepEqual(refreshErrorCopy(err, NOW, LA), {
      title: 'Daily limit reached',
      message:
        "You've reached today's price check limit. Prices still update on the daily schedule. Resets at 4:00 PM.",
    });
  });

  it('gives the cooldown wait in minutes, rounded up', () => {
    const cooldown = (retryAfter?: number): ApiError =>
      new ApiError(429, 'Refresh cooldown', 'server words', `${PROBLEMS}/refresh-cooldown`, { retryAfter });
    assert.deepEqual(refreshErrorCopy(cooldown(1500)), {
      title: 'Refreshed recently',
      message: 'This trip was refreshed recently. Try again in about 25 min.',
    });
    assert.equal(refreshErrorCopy(cooldown(61))?.message, 'This trip was refreshed recently. Try again in about 2 min.');
    assert.equal(refreshErrorCopy(cooldown(5))?.message, 'This trip was refreshed recently. Try again in about 1 min.');
    assert.equal(refreshErrorCopy(cooldown())?.message, 'This trip was refreshed recently. Try again in a little while.');
  });

  it("passes the server's detail through for a disabled or unmetered feature", () => {
    const off = new ApiError(
      503,
      'Feature disabled',
      'Manual refresh is turned off right now. Prices still update daily.',
      `${PROBLEMS}/feature-disabled`,
    );
    assert.deepEqual(refreshErrorCopy(off), {
      title: 'Refresh unavailable',
      message: 'Manual refresh is turned off right now. Prices still update daily.',
    });
    const meter = new ApiError(
      503,
      'Meter unavailable',
      'Usage metering is unavailable. Try again shortly.',
      `${PROBLEMS}/meter-unavailable`,
    );
    assert.equal(refreshErrorCopy(meter)?.message, 'Usage metering is unavailable. Try again shortly.');
  });

  it('is null for anything else, so the caller keeps its own message', () => {
    assert.equal(refreshErrorCopy(new ApiError(502, 'Bad gateway', 'nope')), null);
    assert.equal(refreshErrorCopy(new ApiError(409, 'Busy', 'nope', `${PROBLEMS}/refresh-in-progress`)), null);
    assert.equal(refreshErrorCopy(new Error('boom')), null);
    assert.equal(refreshErrorCopy(undefined), null);
    const noDetail = Object.assign(new Error('x'), { type: `${PROBLEMS}/feature-disabled`, detail: '' });
    assert.equal(refreshErrorCopy(noDetail), null);
  });
});

describe("a plan's limit", () => {
  const err = new ApiError(429, 'Used up', "You've used this month's price checks.", `${PROBLEMS}/allowance-used-up`, {
    limit: 'price_checks',
    retryAfter: 10 * 24 * 60 * 60,
  });
  const words = "You've used this month's price checks. Resets on December 22.";

  it('names the day it comes back, for the assistant and for a refresh', () => {
    const limit = dailyLimitFromError(err, NOW);
    assert.equal(limit && limitTitle(limit, NOW), 'Plan limit reached');
    assert.equal(limit && formatDailyLimit(limit, { ...LA, now: NOW }), words);
    assert.deepEqual(refreshErrorCopy(err, NOW, LA), { title: 'Plan limit reached', message: words });
  });

  it('keeps the daily heading for a limit that lifts today', () => {
    assert.equal(limitTitle({ message: '', resetAt: NOW + 5000 }, NOW), 'Daily limit reached');
  });

  it('never sets a timer further ahead than one can hold', () => {
    assert.equal(limitTimeout({ message: '', resetAt: NOW + 5000 }, NOW), 5000);
    assert.equal(limitTimeout({ message: '', resetAt: NOW + 60 * 86_400_000 }, NOW), 2 ** 31 - 1);
  });
});
