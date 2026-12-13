/**
 * Trip detail layout rules (Wayfinding redesign, P4-D), kept pure so every
 * thin-trip shape can be checked without rendering the screen.
 *
 * Panels, in reading order: `pick` (the pair total, or what was paid once
 * everything is booked), `verdict`, `sides` (one row per tracked side or
 * purchase record), `chart`, `offers` (the Flights and Hotels lists, or the
 * fetching / no-prices line).
 *
 * - compact: one column.
 * - medium: the pick sits beside the verdict, two sides share a row.
 * - expanded / wide: the offers move to a right column (500 / 540 wide).
 *
 * The whole page scrolls as one at every width, on both platforms.
 */
import type { WidthClass } from './layout/width-class';
import { trackedSides } from './offer-snapshot';
import { tripTypeOfLegs } from './trip-form';

export type TripPanel = 'pick' | 'verdict' | 'sides' | 'chart' | 'offers';

export interface TripLayoutInput {
  widthClass: WidthClass;
  /** Every tracked side is bought (`nothingLeftToTrack`). */
  nothingLeft: boolean;
  /** Rows in the sides panel: tracked, unbought sides plus purchase records. */
  sideRows: number;
}

export interface TripLayout {
  panels: TripPanel[];
  /** Width of the right-hand offers column, or null when offers stack below. */
  offersColumn: number | null;
  /** Pick and verdict share a row (pick 300 wide). */
  pickBesideVerdict: boolean;
  /** Sides panel rows laid side by side. */
  sidesColumns: 1 | 2;
}

const OFFERS_COLUMN: Record<WidthClass, number | null> = {
  compact: null,
  medium: null,
  expanded: 500,
  wide: 540,
};

/** Which panels a trip shows and how they are arranged at a width class. */
export function tripLayout({ widthClass, nothingLeft, sideRows }: TripLayoutInput): TripLayout {
  const compact = widthClass === 'compact';
  // Everything booked: what was paid and the records, nothing to price or pick.
  const panels: TripPanel[] = nothingLeft
    ? ['pick', 'sides']
    : ['pick', 'verdict', ...(sideRows > 0 ? (['sides'] as const) : []), 'chart', 'offers'];
  const hasOffers = panels.includes('offers');
  return {
    panels,
    offersColumn: hasOffers ? OFFERS_COLUMN[widthClass] : null,
    pickBesideVerdict: !compact && panels.includes('verdict'),
    sidesColumns: !compact && sideRows === 2 ? 2 : 1,
  };
}

/**
 * Rows in the sides panel: one per tracked, unbought side (its pick and price)
 * plus one record per purchase.
 */
export function sideRowCount(trip: Parameters<typeof trackedSides>[0]): number {
  const { trackFlights, trackHotels } = trackedSides(trip);
  return Number(trackFlights) + Number(trackHotels) + (trip?.purchases ?? []).length;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `YYYY-MM-DD…` → [month index, day], or null when unparseable. */
function monthDay(iso?: string | null): [number, number] | null {
  const m = /^\d{4}-(\d{2})-(\d{2})/.exec(iso ?? '');
  if (!m) return null;
  const month = Number(m[1]) - 1;
  const day = Number(m[2]);
  return month >= 0 && month < 12 && day > 0 ? [month, day] : null;
}

/** "Dec 20 to 26", "Mar 27 to Apr 5", or "Jan 9" for a one-way trip. */
export function tripDateRange(depart?: string | null, ret?: string | null): string {
  const a = monthDay(depart);
  if (!a) return '';
  const start = `${MONTHS[a[0]]} ${a[1]}`;
  const b = monthDay(ret);
  if (!b) return start;
  return b[0] === a[0] ? `${start} to ${b[1]}` : `${start} to ${MONTHS[b[0]]} ${b[1]}`;
}

/** Whole nights between two dates (min 1), or null for a one-way trip. */
export function tripNights(depart?: string | null, ret?: string | null): number | null {
  if (!depart || !ret) return null;
  const a = Date.parse(depart);
  const b = Date.parse(ret);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(Math.round((b - a) / 86400000), 1);
}

/**
 * Nights the hotel prices divide by: the hotel's check-in to check-out when
 * both are set (a multi-city stay), else the trip's dates. Null for a one-way
 * trip with no stay set.
 */
export function stayNights(trip: {
  depart_date?: string | null;
  return_date?: string | null;
  hotel_prefs?: { check_in?: string | null; check_out?: string | null } | null;
}): number | null {
  const stay = trip.hotel_prefs;
  if (stay?.check_in && stay.check_out) {
    const nights = tripNights(stay.check_in, stay.check_out);
    if (nights !== null) return nights;
  }
  return tripNights(trip.depart_date, trip.return_date);
}

/** The band's fact row: dates, nights (round trips only) or "<n> flights" (multi-city), adults. */
export function tripFacts(trip: {
  depart_date?: string | null;
  return_date?: string | null;
  adults?: number | null;
  legs?: { origin: string; destination: string }[] | null;
}): string[] {
  const legs = trip.legs ?? [];
  const multiCity = legs.length > 0 && tripTypeOfLegs(legs) === 'multi_city';
  const nights = tripNights(trip.depart_date, trip.return_date);
  const adults = trip.adults ?? 1;
  const middle = multiCity
    ? [`${legs.length} flights`]
    : nights === null
      ? []
      : [`${nights} night${nights === 1 ? '' : 's'}`];
  return [
    tripDateRange(trip.depart_date, trip.return_date),
    ...middle,
    `${adults} adult${adults === 1 ? '' : 's'}`,
  ].filter(Boolean);
}

/** The pick panel's label, naming the tracked sides. */
export function pickLabel(flights: boolean, hotel: boolean): string {
  if (flights && hotel) return 'Your pick, flights and hotel';
  if (flights) return 'Your pick, flights';
  if (hotel) return 'Your pick, hotel';
  return 'Your pick';
}
