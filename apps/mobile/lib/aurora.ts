/**
 * Pure flight/hotel rendering + Trip-detail selection helpers for the Aurora
 * mobile screens. No React/RN imports so node:test imports this directly — this
 * file carries the mobile lib/** coverage. Mirrors the SEMANTICS of the web
 * app's helpers (airlineChip / stopsBadge / layoverLabel / multiCarrierSubtitle)
 * but is an independent recreation (mobile never imports apps/web code).
 */
import type { components } from './api/types';
import { localDayKey } from './local-day';
import { nothingLeftToTrack } from './purchases';

export type FlightOffer = components['schemas']['FlightOffer'];
export type FlightItinerary = components['schemas']['FlightItinerary'];
export type FlightSegment = components['schemas']['FlightSegment'];
export type HotelOffer = components['schemas']['HotelOffer'];
export type PriceSnapshot = components['schemas']['PriceSnapshotResponse'];

type RouteInsights = components['schemas']['RouteInsights'];

/**
 * IATA codes with a verified square logo on the Kiwi image CDN — the corpus
 * mirrors the API's carrier table (apps/api/app/core/airlines.py). Gating on
 * the corpus matters because the CDN answers unknown codes with a generic
 * placeholder at HTTP 200, so an onError handler alone can never fall back
 * to the monogram chip.
 */
const AIRLINE_LOGO_CODES = new Set([
  'AA', 'AC', 'AF', 'AM', 'AS', 'AV', 'AY', 'AZ', 'B6', 'BA',
  'CM', 'CX', 'DL', 'DY', 'EI', 'EK', 'EY', 'F9', 'FI', 'FR',
  'G4', 'HA', 'IB', 'JL', 'KE', 'KL', 'LA', 'LH', 'LX', 'MX',
  'NH', 'NK', 'NZ', 'OS', 'QF', 'QR', 'SK', 'SN', 'SQ', 'SY',
  'TK', 'TP', 'TS', 'U2', 'UA', 'VS', 'VY', 'W6', 'WN', 'WS',
  'Y4',
]);

/**
 * Square 64px logo URL for a known carrier, or null → render the monogram
 * chip. Hotlinked from Kiwi's public airline image CDN (the same provider
 * whose MCP serves our flight data); assets are never vendored into the repo.
 */
export function airlineLogoUrl(code?: string | null): string | null {
  const key = (code ?? '').trim().toUpperCase();
  if (!AIRLINE_LOGO_CODES.has(key)) return null;
  return `https://images.kiwi.com/airlines/64x64/${key}.png`;
}

/** Carrier display names by IATA code: a copy of web's table (apps/web/src/lib/format.ts). */
const AIRLINE_NAMES: Record<string, string> = {
  UA: 'United',
  AA: 'American',
  DL: 'Delta',
  WN: 'Southwest',
  B6: 'JetBlue',
  AS: 'Alaska',
  NK: 'Spirit',
  F9: 'Frontier',
  HA: 'Hawaiian',
  SY: 'Sun Country',
  BA: 'British Airways',
  LH: 'Lufthansa',
  AF: 'Air France',
  KL: 'KLM',
  EK: 'Emirates',
  QR: 'Qatar Airways',
  SQ: 'Singapore',
  CX: 'Cathay Pacific',
  NH: 'ANA',
  JL: 'JAL',
  KE: 'Korean Air',
  AC: 'Air Canada',
  WS: 'WestJet',
  QF: 'Qantas',
  VS: 'Virgin Atlantic',
  VA: 'Virgin Australia',
  FI: 'Icelandair',
  DY: 'Norwegian',
  FR: 'Ryanair',
  U2: 'easyJet',
  VY: 'Vueling',
  IB: 'Iberia',
  TP: 'TAP Portugal',
  LO: 'LOT',
  LX: 'Swiss',
  OS: 'Austrian',
  SN: 'Brussels',
  EI: 'Aer Lingus',
  AY: 'Finnair',
  SK: 'SAS',
  TK: 'Turkish',
  EY: 'Etihad',
  RJ: 'Royal Jordanian',
  LY: 'El Al',
  MS: 'EgyptAir',
  SA: 'South African',
  CM: 'Copa',
  AV: 'Avianca',
  LA: 'LATAM',
  AM: 'Aeromexico',
};

/** A carrier's display name ("SAS"), or its code when the table has none. */
export function airlineName(code?: string | null): string {
  const key = (code ?? '').trim().toUpperCase();
  return AIRLINE_NAMES[key] ?? key;
}

/** The monogram chip: the carrier code's first two letters. */
export function airlineChip(code?: string | null): { label: string } {
  return { label: (code ?? '').toUpperCase().slice(0, 2) || '··' };
}

export function stopsBadge(
  stops: number,
  viaAirport?: string | null,
): { tone: 'nonstop' | 'stop'; label: string } {
  if (stops <= 0) return { tone: 'nonstop', label: 'NON-STOP' };
  const noun = stops === 1 ? 'STOP' : 'STOPS';
  const via = viaAirport ? ` · ${viaAirport}` : '';
  return { tone: 'stop', label: `${stops} ${noun}${via}` };
}

export function layoverLabel(durationMinutes: number, airportName: string, airportCode: string): string {
  const h = Math.floor(durationMinutes / 60);
  const m = durationMinutes % 60;
  const dur = h > 0 ? `${h}h ${m}m` : `${m}m`;
  return `${dur} layover in ${airportName} (${airportCode})`;
}

export function multiCarrierSubtitle(carriers: string[]): string | null {
  const unique = [...new Set(carriers.filter(Boolean))];
  if (unique.length < 2) return null;
  if (unique.length === 2) return `Operated by ${unique[0]} & ${unique[1]}`;
  return `Operated by ${unique.slice(0, -1).join(', ')} & ${unique[unique.length - 1]}`;
}

export function parsePrice(value?: string | null): number | null {
  if (value === null || value === undefined) return null;
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Build a stable flight key from carrier, flight number, route, and date —
 * "UA-UA670|SFO-RDM|2026-08-22" per segment, joined by "+". Stays stable
 * across API responses for the "same" round trip, so the chart can find a
 * selected pairing in historical snapshots. Mirrors the web app's
 * `flightStableKey` (apps/web/src/lib/price-history.ts).
 */
export function flightStableKey(flight: FlightOffer): string {
  const segments = (flight.itineraries ?? []).flatMap((it) => it.segments ?? []);
  if (segments.length === 0) {
    // Fallback for flat structure - airline code, flight number, departure date
    const code = flight.airline_code ?? '';
    const num = flight.flight_number ?? '';
    const date = flight.departure_time?.slice(0, 10) ?? '';
    if (code && num && date) return `${code}-${num}|${date}`;
    // Last resort: the id (not stable across API calls, but better than nothing)
    return flight.id;
  }
  return segments
    .map((s) => {
      const code = s.carrier_code ?? '';
      const num = s.flight_number ?? '';
      const dep = s.departure_airport ?? '';
      const arr = s.arrival_airport ?? '';
      const date = s.departure_time?.slice(0, 10) ?? '';
      return `${code}-${num}|${dep}-${arr}|${date}`;
    })
    .join('+');
}

/** Stable hotel key: the normalized hotel name. Mirrors the web app. */
export function hotelStableKey(hotel: HotelOffer): string {
  return (hotel.name ?? '').toLowerCase().trim().replace(/\s+/g, ' ');
}

/**
 * Display label for a flight: flight numbers across both itineraries, e.g.
 * "UA670 / UA702" for a typical round trip (segments within a leg join with
 * "+"). Mirrors the web trip-detail's chart-legend label.
 */
export function flightDisplayLabel(flight: FlightOffer): string | null {
  const legLabels = (flight.itineraries ?? [])
    .map((it) =>
      (it.segments ?? [])
        .map((s) => s.flight_number ?? s.carrier_code ?? '')
        .filter(Boolean)
        .join('+'),
    )
    .filter(Boolean);
  if (legLabels.length > 0) return legLabels.join(' / ');
  return flight.flight_number ?? flight.airline_code ?? null;
}

/**
 * Meta label for a segment row: "1h 39m · AS3361". `flight_number` already
 * includes the carrier prefix (e.g. "AS3361", parsed server-side), so it is
 * used as-is — never concatenated with `carrier_code`, which would render
 * "AS AS3361". Falls back to the bare carrier code when the number is missing.
 */
export function segmentMetaLabel(seg: FlightSegment): string {
  const dur = durationLabel(seg.duration_minutes);
  const num = seg.flight_number ?? (seg.carrier_code ?? '').toUpperCase();
  return [dur, num].filter(Boolean).join(' · ');
}

/** "1h 39m" / "45m" style duration, or '' when unknown/non-positive. */
export function durationLabel(minutes?: number | null): string {
  const m = minutes ?? 0;
  if (m <= 0) return '';
  const h = Math.floor(m / 60);
  const min = m % 60;
  if (h <= 0) return `${min}m`;
  return min > 0 ? `${h}h ${min}m` : `${h}h`;
}

export function formatMoneyString(value?: string | null): string {
  const n = parsePrice(value) ?? 0;
  return `$${Math.round(n).toLocaleString('en-US')}`;
}

export function hotelPerNight(total: number, nights: number): number {
  if (nights <= 0) return total;
  return Math.round(total / nights);
}

/** '7:05a' style clock from an ISO datetime. */
export function clockLabel(iso?: string | null): string {
  if (!iso) return '';
  const m = /T(\d{2}):(\d{2})/.exec(iso);
  if (!m) return '';
  let h = Number.parseInt(m[1], 10);
  const min = m[2];
  const ampm = h >= 12 ? 'p' : 'a';
  h = h % 12;
  if (h === 0) h = 12;
  return `${h}:${min}${ampm}`;
}

/**
 * How many days after takeoff a flight lands, as airlines print it: '+1', or
 * '-1' across the date line. Both times are local. Null on the same day.
 */
export function arrivalDays(departure?: string | null, arrival?: string | null): string | null {
  const day = (iso?: string | null) => {
    const date = iso?.slice(0, 10);
    return date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(`${date}T00:00:00Z`) : Number.NaN;
  };
  const days = Math.round((day(arrival) - day(departure)) / 86_400_000);
  if (!Number.isFinite(days) || days === 0) return null;
  return days > 0 ? `+${days}` : String(days);
}

function stopsWord(stops: number): string {
  return stops <= 0 ? 'nonstop' : `${stops} stop${stops > 1 ? 's' : ''}`;
}

/** A renderable flight leg with a stable OUTBOUND/RETURN label. */
export interface FlightLeg {
  label: 'OUTBOUND' | 'RETURN';
  segments: FlightSegment[];
  stops: number;
  totalMinutes: number | null;
}

/**
 * Renderable legs of an offer, labeled by their **original** itinerary position
 * (index 0 = outbound, any later itinerary = return) and skipping legs that
 * carry no segments. Both the collapsed summary and the expanded detail read
 * from this single source, so a leg can never be labeled OUTBOUND in one place
 * and RETURN in the other, and dropping an empty outbound leg never relabels
 * the return as outbound. Mirrors the web trip detail, which renders itinerary 0
 * as "Outbound" and itinerary 1 as "Return" positionally.
 */
export function displayLegs(offer: FlightOffer): FlightLeg[] {
  const legs: FlightLeg[] = [];
  (offer.itineraries ?? []).forEach((itin, i) => {
    const segments = itin.segments ?? [];
    if (segments.length === 0) return;
    legs.push({
      label: i === 0 ? 'OUTBOUND' : 'RETURN',
      segments,
      stops: itin.stops ?? Math.max(segments.length - 1, 0),
      totalMinutes: itin.total_duration_minutes ?? null,
    });
  });
  return legs;
}

function legSummary(segs: FlightSegment[], stops: number): string {
  const first = segs[0];
  const last = segs[segs.length - 1];
  const dep = first?.departure_airport ?? '';
  const arr = last?.arrival_airport ?? '';
  const depT = clockLabel(first?.departure_time);
  const arrT = clockLabel(last?.arrival_time);
  const days = arrivalDays(first?.departure_time, last?.arrival_time);
  return `${depT} ${dep} → ${arrT} ${arr}${days ? ` ${days}` : ''} · ${stopsWord(stops)}`.trim();
}

export function flightSummaryLine(offer: FlightOffer): string {
  const outbound = displayLegs(offer).find((l) => l.label === 'OUTBOUND');
  const segs = outbound?.segments ?? [];
  const first = segs[0];
  const last = segs[segs.length - 1];
  const dep = first?.departure_airport ?? '';
  const arr = last?.arrival_airport ?? '';
  const depT = clockLabel(first?.departure_time ?? offer.departure_time);
  const arrT = clockLabel(last?.arrival_time ?? offer.arrival_time);
  // This line describes the outbound leg only; `offer.stops` is the worst leg
  // of the round trip, so it would mislabel a nonstop outbound.
  const days = arrivalDays(first?.departure_time ?? offer.departure_time, last?.arrival_time ?? offer.arrival_time);
  return `${depT} ${dep} → ${arrT} ${arr}${days ? ` ${days}` : ''} · ${stopsWord(outbound?.stops ?? offer.stops)}`.trim();
}

/**
 * First connecting airport on the leg with the most stops (outbound wins a
 * tie), for the stops badge's "via", so the airport belongs to the leg the
 * count describes. `null` when every leg is a single segment.
 */
export function connectionAirport(legs: FlightLeg[]): string | null {
  let worst: FlightLeg | undefined;
  for (const leg of legs) {
    if (leg.segments.length > 1 && (!worst || leg.stops > worst.stops)) worst = leg;
  }
  return worst?.segments[0]?.arrival_airport ?? null;
}

/**
 * The stops badge for a whole offer. `offer.stops` is the most stops on any
 * known leg (API-normalized), so 0 means nonstop both ways, unless the price
 * covers a return the provider didn't itemize: then only the outbound is
 * known to be nonstop.
 */
export function offerStopsBadge(offer: FlightOffer): { tone: 'nonstop' | 'stop'; label: string } {
  const legs = displayLegs(offer);
  if (offer.stops <= 0) {
    const returnUnknown = offer.round_trip_total && !legs.some((l) => l.label === 'RETURN');
    return returnUnknown ? { tone: 'nonstop', label: 'NON-STOP OUT' } : stopsBadge(0);
  }
  return stopsBadge(offer.stops, connectionAirport(legs));
}

/**
 * Summary line for the return leg of a round trip, or `null` for a one-way
 * offer. Reads the RETURN leg from {@link displayLegs} so it stays consistent
 * with the expanded detail's labeling.
 */
export function returnSummaryLine(offer: FlightOffer): string | null {
  const ret = displayLegs(offer).find((l) => l.label === 'RETURN');
  if (!ret) return null;
  return legSummary(ret.segments, ret.stops);
}

/**
 * A unique idempotency key for `POST /v1/trips` (sent as `X-Idempotency-Key`).
 * Prefers `crypto.randomUUID()` when available; otherwise falls back to a
 * timestamp + random suffix. `rand` is injectable for deterministic testing of
 * the fallback branch.
 */
export function makeIdempotencyKey(rand?: () => string): string {
  if (rand) return rand();
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

// --- Trip-detail selection state (same shape as P1) ---

export interface Selection {
  selectedFlightId: string | null;
  expandedFlightId: string | null;
  selectedHotelId: string | null;
  expandedHotelId: string | null;
}
export type SelectAction = { kind: 'flight'; id: string } | { kind: 'hotel'; id: string };

function cheapestId<T extends { id: string; price: string }>(items: T[]): string | null {
  let best: T | null = null;
  for (const it of items) {
    const p = parsePrice(it.price);
    if (p === null) continue;
    if (best === null || p < (parsePrice(best.price) ?? Infinity)) best = it;
  }
  return best?.id ?? null;
}

export function initialSelection(flights: FlightOffer[], hotels: HotelOffer[]): Selection {
  return {
    selectedFlightId: cheapestId(flights),
    expandedFlightId: null,
    selectedHotelId: cheapestId(hotels),
    expandedHotelId: null,
  };
}

export function selectReducer(state: Selection, action: SelectAction): Selection {
  if (action.kind === 'flight') {
    const reTap = state.selectedFlightId === action.id && state.expandedFlightId === action.id;
    return {
      ...state,
      selectedFlightId: action.id,
      expandedFlightId: reTap ? null : action.id, // selecting expands; re-tap collapses, stays selected
    };
  }
  const reTap = state.selectedHotelId === action.id && state.expandedHotelId === action.id;
  return {
    ...state,
    selectedHotelId: action.id,
    expandedHotelId: reTap ? null : action.id,
  };
}

/**
 * total = flight price + hotel price. A hotel offer's `price` is the whole stay
 * (every night and room, taxes included), the same basis as the price history
 * and the pair verdict, so nothing is multiplied by nights.
 */
export function computeTripTotal(flight: FlightOffer | null, hotel: HotelOffer | null): number {
  const f = flight ? parsePrice(flight.price) ?? 0 : 0;
  const h = hotel ? parsePrice(hotel.price) ?? 0 : 0;
  return Math.round(f + h);
}

export interface ChartPoint {
  /** YYYY-MM-DD of a tracked day (or a merged Google day); absent on the synthetic "Now" point. */
  day?: string;
  /** The day the "Now" point stands for, so it sits at its own date on the x-axis. */
  nowDay?: string;
  label: string;
  /** Google's route-history price on a day before tracking began (see mergeRouteHistory). */
  routeHistory?: number;
  /** Unset when the day's checks missed a tracked side: one side alone is not the trip's total. */
  total?: number;
  /** Cheapest hotel that day; unset when its checks have none. */
  hotel?: number;
  /** Cheapest flight seen that day (the dashed "Flight (min)" series); unset when its checks have none. */
  minFlight?: number;
  /** The selected round trip's price that day (carried forward across gaps). */
  selectedFlight?: number;
  /** The selected hotel's price that day (carried forward across gaps). */
  selectedHotel?: number;
  /**
   * Flight provider the day's plotted snapshot was taken from ("skiplagged" /
   * "kiwi" / "fast_flights"). Null on legacy snapshots predating the marker
   * and on the synthetic "Now" point.
   */
  provider?: string | null;
  /**
   * A purchase date with no check (see withPurchaseSlots in lib/purchases):
   * an x slot for its marker that no series plots.
   */
  empty?: boolean;
}

/**
 * Display names for the known flight providers, keyed by the provider marker
 * stored on each snapshot. The chart's scrub popup names the day's provider
 * ("via SearchApi"). Earlier sources stay listed for the snapshots they left. Mirrors
 * apps/web/src/lib/price-history.ts PROVIDER_META.
 */
export const PROVIDER_META: Record<string, { label: string }> = {
  skiplagged: { label: 'Skiplagged' },
  kiwi: { label: 'Kiwi' },
  fast_flights: { label: 'Fast Flights' },
  searchapi: { label: 'SearchApi' },
};

export interface ChartSeriesOptions {
  selectedFlightKey?: string | null;
  selectedHotelKey?: string | null;
  /** Live price of the currently selected flight, for the synthetic Now point. */
  nowSelectedFlight?: number | null;
  /**
   * Live price of the currently selected hotel, for the synthetic Now point.
   * Pass the offer's `price` exactly as the API returns it (the same basis as
   * the history points), not a per-night x nights total.
   */
  nowSelectedHotel?: number | null;
  /** Cheapest hotel offer price on the same raw basis; defaults to `currentHotel`. */
  nowCheapestHotel?: number | null;
  /** The trip tracks flights and a hotel, so a check with one of them is not a total. */
  bothSides?: boolean;
  /** The viewer's current day (YYYY-MM-DD), where the Now point sits. Defaults to today. */
  today?: string;
  /**
   * Which series the chart plots (see viewSeriesKeys). Default 'total'. Points
   * are identical in every view; only the Now badge label follows the view.
   */
  view?: ChartView;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function dayLabel(day: string): string {
  const [, mo, dom] = day.split('-');
  const idx = Number.parseInt(mo, 10) - 1;
  return MONTHS[idx] && dom ? `${MONTHS[idx]} ${Number.parseInt(dom, 10)}` : day;
}

/**
 * Cheapest price for the selected offer across ALL of a day's snapshots.
 *
 * A day can hold several snapshots (daily cron + manual refreshes), and the
 * selected offer's best quote may live in a snapshot other than the day's
 * cheapest-total one. Mirrors the web app's matching.
 */
export function selectedOfferDailyMin<T>(
  snapshots: PriceSnapshot[],
  offersOf: (snapshot: PriceSnapshot) => T[],
  keyOf: (offer: T) => string,
  selectedKey: string,
): number | null {
  let min: number | null = null;
  for (const snapshot of snapshots) {
    for (const offer of offersOf(snapshot)) {
      if (keyOf(offer) !== selectedKey) continue;
      const price = parsePrice((offer as { price?: string | null }).price);
      if (price !== null && (min === null || price < min)) min = price;
    }
  }
  return min;
}

/**
 * One point per calendar day (the viewer's day of each check): total/hotel/minFlight from the day's
 * cheapest-total snapshot, and the selected flight/hotel matched across ALL of the
 * day's snapshots by stable key (carried forward across days with no match);
 * then a synthetic "Now" point at the live selection so the chart's current
 * dot and the "Now $X" badge track the selection. Mirrors the web
 * price-history chart, including dropping degraded snapshots (no priced
 * component) so they don't plot a fake $0 point.
 */
export function buildChartSeries(
  history: PriceSnapshot[],
  /** Null while the trip has no total: the Now point then has none either. */
  currentTotal: number | null,
  currentHotel: number,
  options: ChartSeriesOptions = {},
): { points: ChartPoint[]; nowLabel: string | null; view: ChartView } {
  const {
    selectedFlightKey,
    selectedHotelKey,
    nowSelectedFlight,
    nowSelectedHotel,
    nowCheapestHotel,
    today = localDayKey(new Date().toISOString()) ?? undefined,
    view = 'total',
  } = options;
  const cheapestByDay = new Map<
    string,
    { total: number; hotel?: number; flight?: number; partial: boolean; provider: string | null }
  >();
  // On a trip that tracks both sides, a check that missed one is no total. (When
  // no check ever had both, the side there is stands as the total, as in the hero.)
  const needBoth =
    options.bothSides === true &&
    history.some((s) => parsePrice(s.flight_price) !== null && parsePrice(s.hotel_price) !== null);
  const snapshotsByDay = new Map<string, PriceSnapshot[]>();
  for (const snap of history) {
    const day = localDayKey(snap.created_at);
    if (!day) continue;
    const flightPrice = parsePrice(snap.flight_price);
    const hotelPrice = parsePrice(snap.hotel_price);
    // No priced component at all = a degraded provider response, not a $0 trip.
    if (flightPrice === null && hotelPrice === null) continue;
    const partial = needBoth && (flightPrice === null || hotelPrice === null);
    const flight = flightPrice ?? (partial ? undefined : 0);
    const hotel = hotelPrice ?? (partial ? undefined : 0);
    const total = (flight ?? 0) + (hotel ?? 0);
    snapshotsByDay.set(day, [...(snapshotsByDay.get(day) ?? []), snap]);
    const existing = cheapestByDay.get(day);
    const better = existing && (existing.partial === partial ? total < existing.total : existing.partial);
    if (!existing || better) {
      cheapestByDay.set(day, { total, hotel, flight, partial, provider: snap.provider ?? null });
    }
  }
  const days = [...cheapestByDay.keys()].sort((a, b) => a.localeCompare(b));

  let lastSelectedFlight: number | null = null;
  let lastSelectedHotel: number | null = null;
  const points: ChartPoint[] = days.map((day) => {
    const v = cheapestByDay.get(day) as {
      total: number;
      hotel?: number;
      flight?: number;
      partial: boolean;
      provider: string | null;
    };
    const daySnapshots = snapshotsByDay.get(day) ?? [];

    let selectedFlight: number | undefined;
    if (selectedFlightKey) {
      const match = selectedOfferDailyMin(
        daySnapshots,
        (s) => (s.flight_offers ?? []) as FlightOffer[],
        flightStableKey,
        selectedFlightKey,
      );
      if (match !== null) {
        selectedFlight = match;
        lastSelectedFlight = match;
      } else if (lastSelectedFlight !== null) {
        selectedFlight = lastSelectedFlight;
      }
    }

    let selectedHotel: number | undefined;
    if (selectedHotelKey) {
      const match = selectedOfferDailyMin(
        daySnapshots,
        (s) => (s.hotel_offers ?? []) as HotelOffer[],
        hotelStableKey,
        selectedHotelKey,
      );
      if (match !== null) {
        selectedHotel = match;
        lastSelectedHotel = match;
      } else if (lastSelectedHotel !== null) {
        selectedHotel = lastSelectedHotel;
      }
    }

    return {
      day,
      label: dayLabel(day),
      total: v.partial ? undefined : v.total,
      hotel: v.hotel,
      minFlight: v.flight,
      selectedFlight,
      selectedHotel,
      provider: v.provider,
    };
  });

  const lastDay = points[points.length - 1];
  // A check made today is the Now point: one day is one place on the x-axis. It
  // keeps its own point when it says something else (an earlier check today was
  // cheaper, or there is no total now).
  const checkedToday =
    lastDay !== undefined &&
    lastDay.day === today &&
    currentTotal !== null &&
    (lastDay.total === undefined || Math.round(lastDay.total) === Math.round(currentTotal));
  if (checkedToday) points.pop();
  points.push({
    label: 'Now',
    nowDay: today,
    ...(checkedToday ? { provider: lastDay.provider } : {}),
    total: currentTotal ?? undefined,
    hotel: nowCheapestHotel ?? currentHotel,
    // Without a key the days already price the picked flights (the ticket path),
    // so their price now continues that line rather than starting another.
    minFlight:
      (selectedFlightKey ? null : nowSelectedFlight) ??
      (lastDay ? lastDay.minFlight : Math.max((currentTotal ?? 0) - currentHotel, 0)),
    selectedFlight: selectedFlightKey ? (nowSelectedFlight ?? lastSelectedFlight ?? undefined) : undefined,
    selectedHotel: nowSelectedHotel ?? lastSelectedHotel ?? undefined,
  });
  const nowPoint = points[points.length - 1];
  // The badge shows the view's hero value: the live selected price, else the cheapest.
  const heroNow =
    view === 'flight'
      ? (nowSelectedFlight ?? nowPoint.minFlight)
      : view === 'hotel'
        ? (nowSelectedHotel ?? nowPoint.hotel)
        : currentTotal;
  const nowLabel = heroNow == null ? null : `Now $${Math.round(heroNow).toLocaleString('en-US')}`;
  return { points, nowLabel, view };
}

/**
 * ChartPoint keys the chart plots for a view, mirroring the web
 * PriceHistoryChart: Total plots the trip total plus each tracked leg's
 * cheapest and selected lines; Flight and Hotel plot only that leg's selected
 * and cheapest series. Points themselves are identical in every view.
 */
export function viewSeriesKeys(
  view: ChartView,
  opts: { trackFlights: boolean; trackHotels: boolean },
): (keyof ChartPoint)[] {
  const flight: (keyof ChartPoint)[] = opts.trackFlights ? ['selectedFlight', 'minFlight'] : [];
  const hotel: (keyof ChartPoint)[] = opts.trackHotels ? ['selectedHotel', 'hotel'] : [];
  if (view === 'flight') return flight;
  if (view === 'hotel') return hotel;
  return ['total', ...flight, ...hotel];
}

export type ChartView = 'total' | 'flight' | 'hotel';

/**
 * Google's route history, cut to the days strictly before the chart's own
 * tracked data starts so the two series never overlap.
 */
export function routeHistoryPoints(
  insights: RouteInsights | null,
  firstTrackedDay: string | null,
): { day: string; routeHistory: number }[] {
  if (!insights) return [];
  return (insights.history ?? [])
    .filter(([day]) => firstTrackedDay === null || day < firstTrackedDay)
    .map(([day, price]) => ({ day, routeHistory: price }))
    .sort((a, b) => a.day.localeCompare(b.day));
}

/** Google's typical price range; null unless both ends are present. */
export function routeBand(insights: RouteInsights | null): { low: number; high: number } | null {
  const low = insights?.typical_low;
  const high = insights?.typical_high;
  return low != null && high != null ? { low, high } : null;
}

/**
 * Merge Google history points into the chart rows on one ordered x-axis,
 * labelled like tracked days. Dated rows are ordered by day; undated rows (the
 * synthetic "Now" point) stay at the end.
 */
export function mergeRouteHistory(
  rows: ChartPoint[],
  points: { day: string; routeHistory: number }[],
): ChartPoint[] {
  const google: ChartPoint[] = points.map((p) => ({
    day: p.day,
    label: dayLabel(p.day),
    routeHistory: p.routeHistory,
    total: 0,
    hotel: 0,
    minFlight: 0,
  }));
  const dated = [...google, ...rows.filter((r) => r.day !== undefined)].sort((a, b) =>
    (a.day as string).localeCompare(b.day as string),
  );
  return [...dated, ...rows.filter((r) => r.day === undefined)];
}

/** Views that make sense for a trip; a single entry means hide the switch. */
export function availableChartViews(opts: {
  trackFlights: boolean;
  trackHotels: boolean;
}): ChartView[] {
  if (opts.trackFlights && opts.trackHotels) return ['total', 'flight', 'hotel'];
  return opts.trackHotels && !opts.trackFlights ? ['hotel'] : ['flight'];
}

/**
 * Y-axis domain fitted to the given series (plus an optional band), padded so
 * lines do not touch the edges. A $0 baseline squashes a single leg's movement.
 */
export function fittedDomain(
  rows: ChartPoint[],
  keys: (keyof ChartPoint)[],
  band?: { low: number; high: number } | null,
): [number, number] | undefined {
  const values: number[] = [];
  for (const row of rows) {
    for (const key of keys) {
      const v = row[key];
      if (typeof v === 'number' && v > 0) values.push(v);
    }
  }
  if (band) values.push(band.low, band.high);
  if (values.length === 0) return undefined;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const pad = Math.max((max - min) * 0.1, max * 0.01, 1);
  return [Math.max(0, Math.floor(min - pad)), Math.ceil(max + pad)];
}

/**
 * Round y-axis ticks inside a fitted [lo, hi] domain (see fittedDomain): steps of
 * 1, 2, 2.5 or 5 times a power of ten, on multiples of the step.
 */
export function fittedTicks([lo, hi]: [number, number]): number[] {
  const span = hi - lo;
  if (!Number.isFinite(span) || span <= 0) return [lo];
  const rawStep = span / 4;
  const pow = 10 ** Math.floor(Math.log10(rawStep));
  const step = Math.max(1, [1, 2, 2.5, 5].map((m) => m * pow).find((s) => s >= rawStep) ?? 10 * pow);
  const ticks: number[] = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi; t += step) ticks.push(t);
  return ticks;
}

/**
 * Window after creation during which a snapshot-less trip is assumed to have
 * its initial server-side price fetch still in flight (trip creation starts a
 * PriceCheckWorkflow). Mirrors the web trip-detail page.
 */
export const INITIAL_FETCH_WINDOW_MS = 15 * 60_000;

/**
 * True when a just-created active trip has no snapshots yet — the detail
 * screen shows a fetching indicator and polls until the first snapshot lands.
 * Recency-gated so an old snapshot-less trip doesn't poll on every visit, and
 * off once nothing is left to track.
 */
export function isAwaitingInitialFetch(
  trip:
    | (Parameters<typeof nothingLeftToTrack>[0] & { status: string; created_at?: string | null })
    | null
    | undefined,
  history: unknown[],
  now: number = Date.now(),
): boolean {
  // A fully booked trip is never checked again: nothing is coming.
  if (!trip || history.length > 0 || nothingLeftToTrack(trip)) return false;
  if (trip.status !== 'active') return false;
  const created = Date.parse(trip.created_at ?? '');
  if (!Number.isFinite(created)) return false;
  return now - created <= INITIAL_FETCH_WINDOW_MS;
}

/** Floor for the initial-fetch status poll (matches the manual-refresh poll). */
export const INITIAL_FETCH_POLL_MIN_MS = 60_000;

/**
 * How long the awaiting-initial-fetch status poll should run: the remainder of
 * the recency window, so a PriceCheckWorkflow that fails after several retry
 * cycles (minutes, not seconds) is still caught while the fetching indicator is
 * up. Clamped to [1 min, window] against short remainders and clock skew.
 */
export function initialFetchPollBudgetMs(
  trip: { created_at?: string | null } | null | undefined,
  now: number = Date.now(),
): number {
  const created = Date.parse(trip?.created_at ?? '');
  if (!Number.isFinite(created)) return INITIAL_FETCH_POLL_MIN_MS;
  const remaining = INITIAL_FETCH_WINDOW_MS - (now - created);
  return Math.min(Math.max(remaining, INITIAL_FETCH_POLL_MIN_MS), INITIAL_FETCH_WINDOW_MS);
}

/**
 * Prices refresh daily, so an active trip with no refresh for longer than a
 * day (plus slack for the run itself) is stuck: a failing nightly refresh
 * leaves the trip `active`. Web twin: STALE_AFTER_MS in
 * apps/web/src/app/trips/page.tsx.
 */
export const STALE_REFRESH_MS = 26 * 60 * 60 * 1000;

/** True when a refresh happened but is older than STALE_REFRESH_MS. Never-refreshed trips are new, not stale. */
export function isRefreshStale(lastRefreshed?: string | null, now: number = Date.now()): boolean {
  if (!lastRefreshed) return false;
  const ms = Date.parse(lastRefreshed);
  return Number.isFinite(ms) && now - ms > STALE_REFRESH_MS;
}
