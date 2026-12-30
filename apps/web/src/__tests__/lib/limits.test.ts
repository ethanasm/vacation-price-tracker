import { ApiError } from "../../lib/api";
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
} from "../../lib/limits";

const PROBLEMS = "https://vacation-price-tracker.dev/problems";
const LA = { locale: "en-US", timeZone: "America/Los_Angeles" };
// 2026-12-12 20:00:00 UTC: noon in Los Angeles, four hours before UTC midnight.
const NOW = Date.UTC(2026, 11, 12, 20, 0, 0);
const FOUR_HOURS = 4 * 60 * 60;

describe("problemSlug", () => {
  it("returns the last path segment of a problem type", () => {
    expect(problemSlug(`${PROBLEMS}/refresh-cooldown`)).toBe("refresh-cooldown");
  });

  it("returns null when there is no usable type", () => {
    expect(problemSlug(undefined)).toBeNull();
    expect(problemSlug("")).toBeNull();
    expect(problemSlug(`${PROBLEMS}/`)).toBeNull();
    expect(problemSlug(42)).toBeNull();
  });
});

describe("reset time", () => {
  it("adds retry_after seconds to now", () => {
    expect(resetAtFrom(90, NOW)).toBe(NOW + 90_000);
  });

  it("falls back to the next UTC midnight without a usable retry_after", () => {
    const midnight = Date.UTC(2026, 11, 13);
    expect(nextUtcMidnight(NOW)).toBe(midnight);
    expect(resetAtFrom(undefined, NOW)).toBe(midnight);
    expect(resetAtFrom(null, NOW)).toBe(midnight);
    expect(resetAtFrom(-5, NOW)).toBe(midnight);
    expect(resetAtFrom(Number.NaN, NOW)).toBe(midnight);
  });

  it("formats the local clock time, rounded to the minute", () => {
    expect(formatClock(NOW + FOUR_HOURS * 1000, LA)).toBe("4:00 PM");
    // 0.4s short of the minute still reads as the minute.
    expect(formatClock(NOW + FOUR_HOURS * 1000 - 400, LA)).toBe("4:00 PM");
    expect(formatResetTime(NOW + FOUR_HOURS * 1000, { ...LA, now: NOW })).toBe("Resets at 4:00 PM.");
  });

  it("formats in the runtime's own zone by default", () => {
    expect(formatResetTime(NOW)).toMatch(/^Resets at \d{1,2}[:.]\d{2}.*\.$/);
  });
});

describe("daily assistant limit", () => {
  const body = {
    type: `${PROBLEMS}/daily-limit-reached`,
    title: "Daily limit reached",
    status: 429,
    detail: "You've reached today's assistant limit. It resets at midnight UTC.",
    limit: "assistant",
    retry_after: FOUR_HOURS,
  };

  it("reads the 429 problem body", () => {
    const err = dailyLimitFromProblem(429, body);
    expect(err).toBeInstanceOf(DailyLimitError);
    expect(err?.message).toBe(body.detail);
    expect(err?.retryAfter).toBe(FOUR_HOURS);
  });

  it("ignores other statuses, other problems and non-objects", () => {
    expect(dailyLimitFromProblem(503, body)).toBeNull();
    expect(dailyLimitFromProblem(429, { ...body, type: `${PROBLEMS}/refresh-cooldown` })).toBeNull();
    expect(dailyLimitFromProblem(429, null)).toBeNull();
    expect(dailyLimitFromProblem(429, "nope")).toBeNull();
  });

  it("uses a default sentence when the body has no detail", () => {
    const err = dailyLimitFromProblem(429, { type: body.type });
    expect(err?.message).toBe("You've reached today's assistant limit.");
    expect(err?.retryAfter).toBeNull();
  });

  it("turns a daily_limit_reached stream chunk into a DailyLimitError", () => {
    const err = errorFromChunk({ error: "Out for today.", code: "daily_limit_reached", retry_after: 60 });
    expect(err).toBeInstanceOf(DailyLimitError);
    expect((err as DailyLimitError).retryAfter).toBe(60);
  });

  it("leaves an ordinary stream error as a plain Error", () => {
    const err = errorFromChunk({ error: "Server error", code: null, retry_after: null });
    expect(err).not.toBeInstanceOf(DailyLimitError);
    expect(err.message).toBe("Server error");
  });

  it("reads the limit from a DailyLimitError", () => {
    const limit = dailyLimitFromError(new DailyLimitError("Out for today.", FOUR_HOURS), NOW);
    expect(limit).toEqual({ message: "Out for today.", resetAt: NOW + FOUR_HOURS * 1000 });
    expect(limit && formatDailyLimit(limit, { ...LA, now: NOW })).toBe("Out for today. Resets at 4:00 PM.");
  });

  it("reads the limit from an ApiError (the elicitation submit)", () => {
    const err = new ApiError(429, "Daily limit reached", body.detail, body.type, {
      limit: "assistant",
      retryAfter: FOUR_HOURS,
    });
    expect(dailyLimitFromError(err, NOW)).toEqual({ message: body.detail, resetAt: NOW + FOUR_HOURS * 1000 });
  });

  it("resets at UTC midnight when the error carries no retry_after", () => {
    const err = new ApiError(429, "Daily limit reached", body.detail, body.type);
    expect(dailyLimitFromError(err, NOW)?.resetAt).toBe(Date.UTC(2026, 11, 13));
  });

  it("uses a default sentence when the error carries no detail", () => {
    const err = Object.assign(new Error("x"), { status: 429, type: body.type });
    expect(dailyLimitFromError(err, NOW)?.message).toBe("You've reached today's assistant limit.");
  });

  it("is null for any other failure", () => {
    expect(dailyLimitFromError(new Error("boom"))).toBeNull();
    expect(dailyLimitFromError(new ApiError(429, "Slow down", "Too many requests"))).toBeNull();
    expect(dailyLimitFromError(new ApiError(503, "Off", "Off", `${PROBLEMS}/feature-disabled`))).toBeNull();
    expect(dailyLimitFromError("nope")).toBeNull();
  });
});

describe("unavailableDetail", () => {
  it("returns the server's sentence for a disabled or unmetered feature", () => {
    const off = new ApiError(503, "Feature disabled", "The assistant is turned off right now.", `${PROBLEMS}/feature-disabled`);
    expect(unavailableDetail(off)).toBe("The assistant is turned off right now.");
    const meter = new ApiError(
      503,
      "Meter unavailable",
      "Usage metering is unavailable. Try again shortly.",
      `${PROBLEMS}/meter-unavailable`
    );
    expect(unavailableDetail(meter)).toBe("Usage metering is unavailable. Try again shortly.");
  });

  it("is null for anything else", () => {
    expect(unavailableDetail(new ApiError(500, "Server error", "boom"))).toBeNull();
    expect(unavailableDetail(new Error("boom"))).toBeNull();
    expect(unavailableDetail(null)).toBeNull();
  });
});

describe("refreshErrorCopy", () => {
  it("names the daily price check limit and its reset time", () => {
    const err = new ApiError(429, "Daily limit reached", "server words", `${PROBLEMS}/daily-limit-reached`, {
      limit: "price_checks",
      retryAfter: FOUR_HOURS,
    });
    expect(refreshErrorCopy(err, NOW, LA)).toEqual({
      title: "Daily limit reached",
      message:
        "You've reached today's price check limit. Prices still update on the daily schedule. Resets at 4:00 PM.",
    });
  });

  it("gives the cooldown wait in minutes, rounded up", () => {
    const cooldown = (retryAfter?: number) =>
      new ApiError(429, "Refresh cooldown", "server words", `${PROBLEMS}/refresh-cooldown`, { retryAfter });
    expect(refreshErrorCopy(cooldown(1500))?.message).toBe(
      "This trip was refreshed recently. Try again in about 25 min."
    );
    expect(refreshErrorCopy(cooldown(61))?.message).toBe(
      "This trip was refreshed recently. Try again in about 2 min."
    );
    expect(refreshErrorCopy(cooldown(5))?.message).toBe(
      "This trip was refreshed recently. Try again in about 1 min."
    );
    expect(refreshErrorCopy(cooldown())?.message).toBe(
      "This trip was refreshed recently. Try again in a little while."
    );
  });

  it("passes the server's detail through for a disabled or unmetered feature", () => {
    const off = new ApiError(
      503,
      "Feature disabled",
      "Manual refresh is turned off right now. Prices still update daily.",
      `${PROBLEMS}/feature-disabled`
    );
    expect(refreshErrorCopy(off)?.message).toBe("Manual refresh is turned off right now. Prices still update daily.");
    const meter = new ApiError(
      503,
      "Meter unavailable",
      "Usage metering is unavailable. Try again shortly.",
      `${PROBLEMS}/meter-unavailable`
    );
    expect(refreshErrorCopy(meter)).toEqual({
      title: "Refresh unavailable",
      message: "Usage metering is unavailable. Try again shortly.",
    });
  });

  it("is null for anything else, so the caller keeps its own message", () => {
    expect(refreshErrorCopy(new ApiError(502, "Bad gateway", "nope"))).toBeNull();
    expect(refreshErrorCopy(new ApiError(409, "Busy", "nope", `${PROBLEMS}/refresh-in-progress`))).toBeNull();
    expect(refreshErrorCopy(new Error("boom"))).toBeNull();
    expect(refreshErrorCopy(undefined)).toBeNull();
    const noDetail = Object.assign(new Error("x"), { type: `${PROBLEMS}/feature-disabled`, detail: "" });
    expect(refreshErrorCopy(noDetail)).toBeNull();
  });
});

describe("a plan's limit", () => {
  const DAYS_10 = 10 * 24 * 60 * 60;
  const err = new ApiError(429, "Used up", "You've used this month's price checks.", `${PROBLEMS}/allowance-used-up`, {
    limit: "price_checks",
    retryAfter: DAYS_10,
  });

  it("names the day it comes back, for the assistant and for a refresh", () => {
    const limit = dailyLimitFromError(err, NOW);
    expect(limit && limitTitle(limit, NOW)).toBe("Plan limit reached");
    expect(limit && formatDailyLimit(limit, { ...LA, now: NOW })).toBe(
      "You've used this month's price checks. Resets on December 22.",
    );
    expect(refreshErrorCopy(err, NOW, LA)).toEqual({
      title: "Plan limit reached",
      message: "You've used this month's price checks. Resets on December 22.",
    });
  });

  it("reads it from a stream's problem body too", () => {
    expect(dailyLimitFromProblem(429, { type: err.type, retry_after: DAYS_10 })).toBeInstanceOf(DailyLimitError);
  });

  it("keeps the daily heading for a limit that lifts today", () => {
    expect(limitTitle({ message: "", resetAt: NOW + FOUR_HOURS * 1000 }, NOW)).toBe("Daily limit reached");
  });

  it("never sets a timer further ahead than a browser can hold", () => {
    expect(limitTimeout({ message: "", resetAt: NOW + 5000 }, NOW)).toBe(5000);
    expect(limitTimeout({ message: "", resetAt: NOW - 5000 }, NOW)).toBe(0);
    expect(limitTimeout({ message: "", resetAt: NOW + 60 * 86_400_000 }, NOW)).toBe(2 ** 31 - 1);
  });
});
