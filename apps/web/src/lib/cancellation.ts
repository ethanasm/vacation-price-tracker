/**
 * Until when a booked hotel can be cancelled for free, and its two reminders: what the
 * form reads from the day, time and time zone typed, and how a saved deadline reads.
 * Pure. The mobile app keeps a copy (apps/mobile/lib/cancellation.ts); keep the two in step.
 *
 * The API decides (apps/api/app/services/hotel_cancellation.py). This works the same
 * moment out first, so the reminders can be shown before anything is saved.
 */
import type { CancellationUpdate, HotelCancellation } from "./api";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const REMIND_HOURS = [72, 24] as const;
const FURTHEST_DAYS = 3 * 365;

export type Repeated = "first" | "second";

/** What the form holds, as typed. */
export interface CutoffDraft {
  /** YYYY-MM-DD */
  date: string;
  /** HH:MM, 24 hours */
  time: string;
  /** An IANA name, or "" until one is chosen. */
  timeZone: string;
  /** Which of the two, for a time that comes twice the night the clocks go back. */
  repeated: Repeated | "";
  remind: boolean;
}

export type CutoffField = "date" | "time" | "timeZone" | "repeated";

export interface Reminder {
  hoursBefore: number;
  dueAt: number;
}

/** What a draft means. Only `ready` can be saved. */
export type CutoffReading =
  | { state: "incomplete"; field: CutoffField }
  | { state: "refused"; field: CutoffField; message: string }
  | { state: "twice"; moments: readonly [number, number] }
  | {
      state: "ready";
      at: number;
      /** Both moments, when the time comes twice that night. */
      moments: readonly number[];
      reminders: Reminder[];
      /** What to know about the reminders, or null when both are to come. */
      note: string | null;
    };

/** The wall clock of `at` in `timeZone`, as if it were UTC. */
function wallClock(at: number, timeZone: string): number {
  const text = new Date(at).toLocaleString("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  const [month, day, year, hour, minute] = (text.match(/\d+/g) ?? []).map(
    Number,
  );
  // Some engines call midnight 24:00.
  return Date.UTC(year, month - 1, day, hour % 24, minute);
}

/** The moments a wall clock in `timeZone` shows this day and time: one, none when the clocks skip it, or two. */
export function momentsOf(
  date: string,
  time: string,
  timeZone: string,
): number[] {
  const wall = Date.parse(`${date}T${time}:00Z`);
  if (Number.isNaN(wall)) return [];
  const found = [-1.5, 0, 1.5]
    .map((days) => wall + days * DAY_MS)
    .map((near) => wall + near - wallClock(near, timeZone))
    .filter((at) => wallClock(at, timeZone) === wall);
  return [...new Set(found)].sort((a, b) => a - b);
}

/**
 * "Sep 18, 6:00 PM GMT+2": a moment on the clock of `timeZone`, or the reader's own. With the
 * year when it isn't this one, so a wrong year typed doesn't look right.
 */
export function formatMoment(
  at: number,
  now: number,
  timeZone?: string,
): string {
  const when = new Date(at);
  const year = (moment: number) =>
    new Date(moment).toLocaleDateString("en-US", { timeZone, year: "numeric" });
  const day = when.toLocaleDateString("en-US", {
    timeZone,
    month: "short",
    day: "numeric",
    year: year(at) === year(now) ? undefined : "numeric",
  });
  const clock = when.toLocaleTimeString("en-US", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
  return `${day}, ${clock.replace(/[\u202f\u00a0]/g, " ")}`;
}

/** "Los Angeles" from "America/Los_Angeles". */
export function placeOf(timeZone: string): string {
  return (timeZone.split("/").pop() ?? timeZone).replace(/_/g, " ");
}

/** The time zone as the list shows it: "America/Los Angeles". */
export function zoneLabel(timeZone: string): string {
  return timeZone.replace(/_/g, " ");
}

/** "Los Angeles time": whose clock the reminder times are on. */
export function ownClock(): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return zone ? `${placeOf(zone)} time` : "Your time";
}

function remindersFor(at: number, now: number): Reminder[] {
  return REMIND_HOURS.map((hoursBefore) => ({
    hoursBefore,
    dueAt: at - hoursBefore * HOUR_MS,
  })).filter(({ dueAt }) => dueAt > now);
}

function reminderNote(remind: boolean, left: number): string | null {
  if (!remind) return "Reminders off";
  if (left === 0) return "Both reminder times have passed.";
  return left === 1 ? "The 72-hour reminder time has passed." : null;
}

/** The first and last day the API takes. */
export function cutoffDays(now: number): { min: string; max: string } {
  const iso = (at: number) => new Date(at).toISOString().slice(0, 10);
  return { min: "2020-01-01", max: iso(now + FURTHEST_DAYS * DAY_MS) };
}

export const SKIPPED =
  "The clocks jump past this time. Confirm a valid local time with the hotel.";
export const PASSED = "That time has already passed where the hotel is.";
export const UNKNOWN_ZONE =
  "This device doesn't know that time zone. Choose a city with the same time.";

/** What `draft` means now. A `saved` deadline may have passed: its reminders can still be switched off. */
export function readCutoff(
  draft: CutoffDraft,
  now: number,
  saved?: HotelCancellation | null,
): CutoffReading {
  const { date, time, timeZone, repeated, remind } = draft;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date))
    return { state: "incomplete", field: "date" };
  if (!/^\d{2}:\d{2}$/.test(time))
    return { state: "incomplete", field: "time" };
  if (!timeZone) return { state: "incomplete", field: "timeZone" };
  const { min, max } = cutoffDays(now);
  if (date < min || date > max)
    return {
      state: "refused",
      field: "date",
      message: "Use a date within three years.",
    };
  let moments: number[];
  try {
    moments = momentsOf(date, time, timeZone);
  } catch {
    return { state: "refused", field: "timeZone", message: UNKNOWN_ZONE };
  }
  if (moments.length === 0)
    return { state: "refused", field: "time", message: SKIPPED };
  if (moments.length > 1 && !repeated)
    return { state: "twice", moments: [moments[0], moments[1]] };
  const at = moments[moments.length > 1 && repeated === "second" ? 1 : 0];
  if (at <= now && !(saved && Date.parse(saved.cutoff_at) === at))
    return { state: "refused", field: "date", message: PASSED };
  const reminders = remind ? remindersFor(at, now) : [];
  return {
    state: "ready",
    at,
    moments,
    reminders,
    note: at <= now ? PASSED : reminderNote(remind, reminders.length),
  };
}

const ASK: Record<CutoffField, string> = {
  date: "Enter the cutoff date on your receipt.",
  time: "Enter the cutoff time on your receipt.",
  timeZone: "Choose the hotel's time zone.",
  repeated: "This time comes twice that night. Choose which one.",
};

/** Why the draft can't be saved and where to fix it, or null when it can. */
export function cutoffProblem(
  reading: CutoffReading,
): { field: CutoffField; message: string } | null {
  if (reading.state === "ready") return null;
  if (reading.state === "refused")
    return { field: reading.field, message: reading.message };
  const field = reading.state === "twice" ? "repeated" : reading.field;
  return { field, message: ASK[field] };
}

/** The form's start: the saved deadline, or empty. Nothing is filled in from a listing. */
export function cutoffDraft(saved?: HotelCancellation | null): CutoffDraft {
  if (!saved)
    return { date: "", time: "", timeZone: "", repeated: "", remind: false };
  return {
    date: saved.date,
    time: saved.time.slice(0, 5),
    timeZone: saved.time_zone,
    repeated: saved.repeated_time ?? "",
    remind: saved.remind,
  };
}

/** What to send. `revision` is the saved deadline's, or the purchase's once one was removed. */
export function cutoffBody(
  draft: CutoffDraft,
  reading: CutoffReading,
  revision: string | null,
): CancellationUpdate {
  const twice = reading.state === "ready" && reading.moments.length > 1;
  return {
    date: draft.date,
    time: draft.time,
    time_zone: draft.timeZone,
    repeated_time: twice && draft.repeated ? draft.repeated : null,
    remind: draft.remind,
    revision,
  };
}

/** A saved deadline in two lines, for the trip page. */
export function deadlineLines(
  saved: HotelCancellation,
  now: number,
): { headline: string; detail: string } {
  const at = Date.parse(saved.cutoff_at);
  const over = at <= now;
  let when: string;
  try {
    when = formatMoment(at, now, saved.time_zone);
  } catch {
    when = formatMoment(at, now);
  }
  const next = saved.reminders
    .filter((each) => each.status === "pending")
    .map((each) => Date.parse(each.due_at))
    .sort((a, b) => a - b)
    .at(0);
  let reminders = "No reminders left";
  if (!saved.remind) reminders = "Reminders off";
  else if (!over && next !== undefined)
    reminders =
      next <= now
        ? "Sending a reminder"
        : `Next reminder ${formatMoment(next, now)}`;
  return {
    headline: `${over ? "Free cancellation ended" : "Cancel free until"} ${when}`,
    detail: `${zoneLabel(saved.time_zone)} · ${reminders}`,
  };
}

/** How reminders would arrive: "Email and push", or null when nothing is switched on. */
export function channelWords(
  channels: readonly ("email" | "push")[] | undefined,
): string | null {
  const email = channels?.includes("email");
  const push = channels?.includes("push");
  if (email && push) return "Email and push";
  if (email) return "Email";
  return push ? "Push" : null;
}

export const NO_CHANNEL =
  "Email and push are off, so no reminder can reach you. Turn one on in Settings.";

/** What the listing said, as a hint beside the form. It never fills anything in. */
export function listingHint(until: string | null | undefined): string {
  const use = "Use the exact hotel time on your receipt.";
  return until ? `Listing suggested ${until}. ${use}` : use;
}
