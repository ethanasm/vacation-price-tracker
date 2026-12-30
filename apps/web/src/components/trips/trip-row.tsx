import { forwardRef, type HTMLAttributes, type ReactNode } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowLeftRight, ArrowRight, Check, Clock, Pause, Plane } from "lucide-react";
import { Chip } from "@/components/ui/chip";
import { Pictogram } from "@/components/ui/pictogram";
import { alertListLine, alertPrices, type PriceAlert } from "@/lib/alert-line";
import type { Purchase, SideInsight } from "@/lib/api";
import { formatPrice, formatShortDate, formatTimestamp } from "@/lib/format";
import { PURCHASE_COPY, PURCHASE_KINDS, bookedLine, purchaseOf } from "@/lib/purchases";
import { routeChain } from "@/lib/leg-board";
import styles from "./trip-row.module.css";
import { VerdictLine } from "./verdict-line";

export type TripStatus = "ACTIVE" | "PAUSED" | "ERROR" | "EXPIRED";

/** A trip as the home list shows it (prices parsed, status upper-cased). */
export interface TripSummary {
  id: string;
  name: string;
  origin_airport: string;
  destination_code: string;
  depart_date: string;
  return_date: string | null;
  is_round_trip: boolean;
  status: TripStatus;
  total_price: number | null;
  /** Each side's newest price, for an alert on that side. */
  flight_price?: number | null;
  hotel_price?: number | null;
  track_flights?: boolean;
  track_hotels?: boolean;
  /** The price alert in force; null or missing when it is off. */
  alert?: PriceAlert | null;
  /** Last price refresh; null until the first refresh lands. */
  updated_at: string | null;
  /** Bought sides; the total covers only what is still tracked. */
  purchases: Purchase[];
  /** Every side bought or never tracked: show what was paid, not a price. */
  all_booked: boolean;
  /** The trip's flights in order, when multi-city trips are on: the codes become the chain. */
  legs?: { origin: string; destination: string }[];
}

/**
 * Prices refresh daily, so an active trip with no refresh for longer than a
 * day (plus slack for the run itself) is stuck. A failing nightly refresh
 * leaves the trip ACTIVE, so this is the only signal the list has.
 */
const STALE_AFTER_MS = 26 * 60 * 60 * 1000;

export function isStale(updatedAt: string | null, now = Date.now()): boolean {
  if (!updatedAt) return false; // never refreshed yet: a new trip, not a stuck one
  const ms = Date.parse(updatedAt);
  return Number.isFinite(ms) && now - ms > STALE_AFTER_MS;
}

/**
 * Active is the normal state, so a healthy active trip gets no chip: only
 * paused, errored or expired trips, and active ones whose prices have gone
 * stale, call attention to themselves.
 */
function StatusChip({ trip }: Readonly<{ trip: TripSummary }>) {
  switch (trip.status) {
    case "PAUSED":
      return <Chip kind="paused" icon={Pause}>Paused</Chip>;
    case "ERROR":
      return <Chip kind="error" icon={AlertTriangle}>Error</Chip>;
    case "EXPIRED":
      return <Chip kind="expired" icon={Clock}>Expired</Chip>;
    case "ACTIVE":
      break;
    default:
      // A status this client doesn't know yet: say it as the API does.
      return <Chip kind="paused">{trip.status}</Chip>;
  }
  if (!isStale(trip.updated_at)) return null;
  return (
    <span title={`Prices last refreshed ${formatTimestamp(trip.updated_at as string).toLowerCase()}`}>
      <Chip kind="stale" icon={Clock}>Stale</Chip>
    </span>
  );
}

/** The trip's total, or what was paid once nothing is left to track. */
export function tripTotalText(trip: TripSummary): string {
  return trip.all_booked ? bookedLine(trip.purchases) : formatPrice(trip.total_price);
}

type TripRowProps = Readonly<{ trip: TripSummary; actions: ReactNode; verdict?: SideInsight | null }> & HTMLAttributes<HTMLDivElement>;

/**
 * One trip on the home list. Compact: codes and total, then name and chips,
 * then dates and Actions. From medium: one line. The trip's verdict goes under
 * both, in the words the trip page uses. The name's link stretches
 * over the row; `actions` (the labelled Actions menu) sits above it.
 * Extra props land on the row so a context-menu trigger can wrap it.
 */
/** The home list's rows. From medium they share one set of columns (subgrid). */
export function TripRowList({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <div role="rowgroup" className={styles.list}>
      {children}
    </div>
  );
}

export const TripRow = forwardRef<HTMLDivElement, TripRowProps>(function TripRow(
  { trip, actions, verdict, className, ...rest },
  ref,
) {
  const alertLine =
    trip.all_booked || trip.status === "EXPIRED"
      ? null
      : alertListLine(
          trip.alert,
          alertPrices(
            { total: trip.total_price, flight: trip.flight_price ?? null, hotel: trip.hotel_price ?? null },
            {
              trackFlights: trip.track_flights !== false && purchaseOf(trip.purchases, "flight") === null,
              trackHotels: trip.track_hotels !== false && purchaseOf(trip.purchases, "hotel") === null,
            },
          ),
        );
  const RouteIcon = trip.is_round_trip ? ArrowLeftRight : ArrowRight;
  return (
    // biome-ignore lint/a11y/useFocusableInteractive: a static table row, not a grid; its link and Actions button take focus
    <div ref={ref} role="row" className={`${styles.row} ${className ?? ""}`} data-testid={`trip-row-${trip.id}`} {...rest}>
      <span className={styles.pict} aria-hidden="true">
        <Pictogram icon={trip.all_booked ? Check : Plane} />
      </span>
      <div role="cell" className={styles.main}>
        <Link href={`/trips/${trip.id}`} className={styles.name}>
          {trip.name}
        </Link>
        <StatusChip trip={trip} />
        {PURCHASE_KINDS.filter((kind) => purchaseOf(trip.purchases, kind) !== null).map((kind) => (
          <Chip key={kind} kind="done" icon={Check}>
            {PURCHASE_COPY[kind].chip}
          </Chip>
        ))}
      </div>
      {trip.legs && trip.legs.length > 0 ? (
        <div role="cell" className={styles.codes} data-testid="trip-row-route">
          {routeChain(trip.legs).map((code, index) => (
            <span key={`${code}-${index}`} className="contents">
              {index > 0 && (
                <>
                  <ArrowRight className={styles.routeIcon} strokeWidth={3} aria-hidden="true" />
                  <span className="sr-only"> to </span>
                </>
              )}
              <span>{code}</span>
            </span>
          ))}
        </div>
      ) : (
        <div role="cell" className={styles.codes}>
          <span>{trip.origin_airport}</span>
          <RouteIcon className={styles.routeIcon} strokeWidth={3} role="img" aria-label={trip.is_round_trip ? "round trip" : "one way"} />
          <span>{trip.destination_code}</span>
        </div>
      )}
      <div role="cell" className={styles.dates}>
        {formatShortDate(trip.depart_date)}
        {trip.return_date && ` – ${formatShortDate(trip.return_date)}`}
      </div>
      <div role="cell" className={styles.total}>
        {tripTotalText(trip)}
        {alertLine && (
          <small className={alertLine.reached ? styles.alertReached : styles.alert} data-testid="trip-row-alert">
            {alertLine.text}
          </small>
        )}
      </div>
      <div role="cell" className={styles.actions}>
        {actions}
      </div>
      <div role="cell" className={styles.verdictCell}>
        {verdict && <VerdictLine verdict={verdict} tripId={trip.id} />}
      </div>
    </div>
  );
});
