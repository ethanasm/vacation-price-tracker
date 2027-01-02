/**
 * What each row of the trips list says. Pure. The mobile app keeps a copy
 * (apps/mobile/lib/trips-list.ts); keep the two in step.
 */
import type { components } from "./api/types";
import { formatPrice } from "./format";
import { nothingLeftToTrack } from "./purchases";
import { daySpan, noPriceNote, trackingOf } from "./trip-board";

type Schemas = components["schemas"];
type Listed = Schemas["TripResponse"];
type Plan = Schemas["PlanResponse"];
type Comparison = Schemas["ComparisonOut"];
type Insight = Schemas["TripInsight"];

/** Checks happen at 5 AM Pacific, so every time in the list is Pacific. */
const PACIFIC = "America/Los_Angeles";
/** One daily check and its retries may fail before a price counts as old. */
const FRESH_MS = 36 * 3_600_000;

/** "Jan 3, 5 AM" */
export function pacificTime(iso: string): string {
  const at = new Date(iso);
  const day = at.toLocaleDateString("en-US", {
    timeZone: PACIFIC,
    month: "short",
    day: "numeric",
  });
  const time = at
    .toLocaleTimeString("en-US", {
      timeZone: PACIFIC,
      hour: "numeric",
      minute: "2-digit",
    })
    .replace(":00", "");
  return `${day}, ${time}`;
}

export type RowTone = "good" | "warm" | "plain";

export interface TripRowView {
  month: string;
  day: string;
  name: string;
  /** "SFO → MUC · Sep 18–26" */
  route: string;
  status: string;
  tone: RowTone;
  schedule: string;
  /** How the price moved since the day before's. */
  change: { text: string; up: boolean; spoken: string } | null;
  price: string;
  /** "Tracked", "Last known", "Remaining · $1,420 paid". */
  about: string;
  /** Everything is paid. */
  done: boolean;
  /** A tracked side has no price. */
  missing: boolean;
}

const MONTHS =
  "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

/** "SFO → MUC", "SFO → VIE → LHR → SFO", "Hotel only". */
export function tripRoute(
  trip: Pick<
    Listed,
    "origin_airport" | "destination_code" | "legs" | "track_flights"
  > & { purchases?: readonly { kind: string }[] },
): string {
  const flies =
    trip.track_flights !== false ||
    (trip.purchases ?? []).some(({ kind }) => kind === "flight");
  if (!flies) return "Hotel only";
  const legs = trip.legs ?? [];
  if (legs.length < 2 || (legs.length === 2 && legs[1].destination === legs[0].origin))
    return `${trip.origin_airport} → ${trip.destination_code}`;
  return legs
    .flatMap(({ origin, destination }, index) =>
      index > 0 && legs[index - 1].destination === origin
        ? [destination]
        : [origin, destination],
    )
    .join(" → ");
}

export const tripDays = (
  trip: Pick<Listed, "depart_date" | "return_date">,
): string =>
  trip.return_date
    ? daySpan(trip.depart_date, trip.return_date)
    : daySpan(trip.depart_date, trip.depart_date).split("–")[0];

/** The move from the day before, when the insights' newest price is the one on the row. */
function changeOf(
  insight: Insight | undefined,
  total: number,
): TripRowView["change"] {
  const side = insight?.verdict;
  const [before, now] = (side?.points ?? []).slice(-2);
  if (!before || !now || Math.round(now.price) !== Math.round(total))
    return null;
  const gap = Math.round(now.price) - Math.round(before.price);
  if (gap === 0) return null;
  const amount = formatPrice(Math.abs(gap));
  return {
    text: `${gap > 0 ? "↑" : "↓"} ${amount}`,
    up: gap > 0,
    spoken: `${gap > 0 ? "Up" : "Down"} ${amount}`,
  };
}

const amount = (value: string | null | undefined) =>
  value == null || value === "" ? null : Number(value);

export function tripRow(
  trip: Listed,
  insight: Insight | undefined,
  now: Date,
): TripRowView {
  const purchases = trip.purchases ?? [];
  const bought = (kind: string) => purchases.some((each) => each.kind === kind);
  const paid = purchases.reduce((sum, { price }) => sum + Number(price), 0);
  const done = nothingLeftToTrack(trip);
  const open = [
    trip.track_flights && !bought("flight") && "Flights",
    trip.track_hotels && !bought("hotel") && "Hotel",
  ].filter(Boolean);
  const total = amount(trip.receipt?.tracked_total) ?? amount(trip.total_price);
  const missing = !done && total === null;
  const paused = trip.status === "paused";
  const over = trip.status === "expired";
  const checked = trip.last_refreshed ?? null;
  const late =
    !done &&
    !paused &&
    !over &&
    checked !== null &&
    (trip.status === "error" || now.getTime() - Date.parse(checked) > FRESH_MS);

  let status = open.join(" + ");
  let tone: RowTone = "plain";
  if (done) [status, tone] = ["Booked", "good"];
  else if (over) status = "Ended";
  else if (late) [status, tone] = ["Check delayed", "warm"];
  else if (paused) [status, tone] = ["Paused", "warm"];
  else if (missing) [status, tone] = ["No quote yet", "warm"];

  const next = trip.receipt?.next_check_at;
  let schedule = checked ? `Checked ${pacificTime(checked)}` : "Not checked yet";
  if (done || over) schedule = "Checks complete";
  else if (paused) schedule = "Checks stopped";
  else if (next) schedule = `${late ? "Retry" : "Next check"} ${pacificTime(next)}`;

  const estimate = amount(trip.receipt?.estimated_total);
  let about = "Tracked";
  if (done) about = "Paid";
  else if (missing) about = noPriceNote(trackingOf(trip.status));
  else if (late || over || paused) about = "Last known";
  else if (paid > 0) about = `Remaining · ${formatPrice(paid)} paid`;
  else if (
    estimate !== null &&
    total !== null &&
    Math.round(estimate) !== Math.round(total)
  )
    about = `Tracked · ${formatPrice(estimate)} est.`;

  const moves = total !== null && !late && !paused && !over && paid === 0;
  return {
    month: MONTHS[Number(trip.depart_date.slice(5, 7)) - 1],
    day: String(Number(trip.depart_date.slice(8, 10))),
    name: trip.name,
    route: `${tripRoute(trip)} · ${tripDays(trip)}`,
    status,
    tone,
    schedule,
    change: moves ? changeOf(insight, total) : null,
    price: done ? formatPrice(paid) : total === null ? "—" : formatPrice(total),
    about,
    done,
    missing,
  };
}

/** Takes one of the plan's places, as the server counts them. */
export const usesPlace = ({ status }: Pick<Listed, "status">): boolean =>
  status === "active" || status === "error";

/** "2 of 3 active · Trial ends Mar 15". Without plans, only how many are active. */
export function activeText(
  trips: readonly Pick<Listed, "status">[],
  plan: Plan | null,
): string {
  const active = trips.filter(usesPlace).length;
  if (!plan?.subscriptions_enabled || plan.state === "free") return `${active} active`;
  const count = `${active} of ${plan.trips_allowed} active`;
  if (plan.state !== "trial" || !plan.until) return count;
  const ends = new Date(plan.until).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });
  return `${count} · Trial ends ${ends}`;
}

/** The list's row for the last date comparison, or null when there is nothing to go back to. */
export function comparisonRow(
  comparison: Comparison | null,
  placeOf: (airport: string) => string | null | undefined,
): { title: string; about: string } | null {
  if (!comparison) return null;
  const { search } = comparison;
  if (comparison.status === "running")
    return { title: "Checking your dates", about: "View progress" };
  const place = placeOf(search.destination) ?? search.destination;
  return {
    title: "Last date comparison",
    about: `${place} · ${daySpan(search.first_day, search.last_day)}`,
  };
}
