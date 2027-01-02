"use client";

import React, { use, useId, useReducer, useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  ArrowUp,
  BedDouble,
  ChevronDown,
  Clock,
  EyeOff,
  Loader2,
  Pencil,
  Plane,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { CartesianGrid, Line, LineChart, ReferenceArea, ReferenceDot, ReferenceLine, XAxis, YAxis } from "recharts";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { EmptyState } from "@/components/ui/empty-state";
import { Pictogram } from "@/components/ui/pictogram";
import { Switch } from "@/components/ui/switch";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import type { TripDetail, PriceSnapshot, ApiFlightOffer, ApiHotelOffer, Purchase, PurchaseKind } from "@/lib/api";
import { api, ApiError } from "@/lib/api";
import { refreshErrorCopy } from "@/lib/limits";
import { localDayKey } from "@/lib/local-day";
import { formatPrice, formatShortDate, formatLocalShortDate, formatDuration, formatFlightTime, renderStars, getAirlineName } from "@/lib/format";
import { formatMoney } from "@/lib/typed-price";
import type { ApiFlightItinerary, ApiFlightSegment } from "@/lib/api";
import { useSSEContextOptional } from "@/lib/sse-provider";
import { useFeatures } from "@/context/FeaturesContext";
import { AlertLine } from "@/components/trip/alert-line";
import { TRIP_QUESTIONS, TripChat, type AskedQuestion } from "@/components/trip/trip-chat";
import { ChatToggle, FloatingChatToggle, useChatExpanded } from "@/components/dashboard/chat-toggle";
import { FirstCheck } from "@/components/trip/first-check";
import { isRechecking, noPriceYet, ticketIds } from "@/lib/first-check";
import { LegRows } from "@/components/trip/leg-rows";
import {
  arrivalDays,
  flightSeries,
  flightsLabel,
  anyFlightPicked,
  isPricing,
  shownBasisKey,
  withPick,
  CHECKING_PRICE,
  priceCovers,
  routeChain,
  separatedLeg as findSeparatedLeg,
} from "@/lib/leg-board";
import {
  PROVIDER_META,
  aggregateDailyPriceHistory,
  flightStableKey,
  hotelStableKey,
  parsePrice,
  availableChartViews,
  fittedDomain,
  fittedTicks,
  mergeRouteHistory,
  routeBand,
  routeHistoryPoints,
  type ChartRow,
  type ChartView,
  type DailyPricePoint,
} from "@/lib/price-history";
import {
  layoverLabel,
  multiCarrierSubtitle,
  stopsBadge,
} from "@/lib/aurora";
import { AirlineChip } from "@/components/aurora/airline-chip";
import { HotelPhoto } from "@/components/aurora/hotel-photo";
import { PairVerdictStrip } from "@/components/aurora/pair-verdict-strip";
import { ChartViewSwitch } from "@/components/aurora/chart-view-switch";
import { latestRouteInsights, pairLabels, pairTrend } from "@/lib/pair-verdict";
import { alertPrice, dayNumber, lowestPoint, withAlertPrice, withCheckingDay, withGaps } from "@/lib/chart-scale";
import { alertPrices, type AlertPrefs } from "@/lib/alert-line";
import { offerSnapshot, trackedSides, tripOffers } from "@/lib/offer-snapshot";
import { EMPTY_SELECTION, carrySelection, cheapestFlightKey, type OfferSelection } from "@/lib/offer-selection";
import { cheapestHotel, hasHotelStay, hotelCheckNote, missingHotelNote, pairLead, trackedHotel, withHotelPick } from "@/lib/hotel-pick";
import {
  MARK_FAILED,
  PURCHASE_COPY,
  PURCHASE_KINDS,
  UNDO_FAILED,
  closesMarkForm,
  everythingBookedLine,
  nothingLeftToTrack,
  purchaseBody,
  purchaseDraft,
  withPurchaseDays,
  purchaseOf,
  type PurchaseDraft,
} from "@/lib/purchases";
import { BOOK_COPY } from "@/lib/booking";
import { BookDialog } from "@/components/trip/book-dialog";
import { MarkBoughtDialog, type MarkBoughtRequest } from "@/components/aurora/mark-bought-dialog";
import { PurchaseRecord } from "@/components/aurora/purchase-record";
import { PurchaseSheet, type PurchaseRequest, type SideForSale } from "@/components/trip-detail/purchase-sheet";
import { TripBoard } from "@/components/trip-detail/trip-board";
import { localToday } from "@/components/compare/search-sheet";
import { offersNearby } from "@/lib/compare";
import { SignBand } from "@/components/shell/sign-band";
import menu from "@/components/shell/menu.module.css";
import { BoardBand, BoardTabs } from "@/components/trip-detail/board-band";
import boardStyles from "@/components/trip-detail/trip-detail.module.css";
import TripDetailLoading from "./loading";
import styles from "./page.module.css";

/**
 * Single source of truth for which flight is selected and which (if any)
 * row is expanded. A row's radio selects it; its Details button toggles its
 * panel (one open row per side). This keeps the interactive screen's state
 * coherent so the selection -> total -> chart recompute stays consistent.
 */
type SelectionState = OfferSelection;
type SelectionAction =
  | { type: "selectFlight"; id: string }
  | { type: "toggleFlightDetails"; id: string }
  | { type: "toggleHotelDetails"; id: string }
  | { type: "offersLoaded"; snapshot: PriceSnapshot | undefined };

function selectionReducer(state: SelectionState, action: SelectionAction): SelectionState {
  switch (action.type) {
    case "selectFlight":
      return { ...state, selectedFlightId: action.id };
    case "toggleFlightDetails":
      return { ...state, expandedFlightId: state.expandedFlightId === action.id ? null : action.id };
    case "toggleHotelDetails":
      return { ...state, expandedHotelId: state.expandedHotelId === action.id ? null : action.id };
    case "offersLoaded":
      // Keep the flight's pick while it is still listed (see carrySelection).
      return carrySelection(state, action.snapshot);
  }
}

// Window after creation during which a snapshot-less trip is assumed to have
// its initial server-side price fetch still in flight (creation starts a
// PriceCheckWorkflow). Mirrors apps/mobile/lib/aurora.ts.
const INITIAL_FETCH_WINDOW_MS = 15 * 60_000;

/**
 * Display label for a flight: all flight numbers across both itineraries.
 * For a typical round trip with no connections this looks like "UA1809 / UA1810".
 * Itineraries are separated by " / "; segments within an itinerary by "+".
 *
 * Note: segment.flight_number already includes the carrier prefix (e.g. "UA1809"),
 * so we use it directly rather than concatenating carrier_code + flight_number.
 */
const flightDisplayLabel = (flight: ApiFlightOffer): string | undefined => {
  const itineraries = flight.itineraries ?? [];
  const itinLabels = itineraries
    .map((it) => {
      const segs = it.segments ?? [];
      return segs
        .map((s) => s.flight_number ?? s.carrier_code ?? "")
        .filter(Boolean)
        .join("+");
    })
    .filter(Boolean);
  if (itinLabels.length > 0) return itinLabels.join(" / ");
  return flight.flight_number ?? flight.airline_code ?? undefined;
};

/** Display label for a provider marker ("fast_flights" → "Fast Flights"). */
function providerLabel(provider: string): string {
  const meta = PROVIDER_META[provider];
  if (meta) return meta.label;
  return provider
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

/** The series a view plots: the total, or that side's pick (else the day's cheapest). */
function plottedKey(view: ChartView, flightKey: string | null) {
  if (view === "total") return "total";
  if (view === "flight") return flightKey ? "selectedFlight" : "minFlight";
  return "minHotel"; // The picked hotel's price, else the day's cheapest.
}

/** A chart row and where its day sits on the x-axis (see dayNumber). */
type PlacedRow = ChartRow & { x: number };

function PriceHistoryChart({
  chartData: trackedData,
  view,
  routePoints,
  band,
  hotelLabel,
  selectedFlightKey,
  selectedFlightLabel,
  purchases = [],
  alert = null,
  checkingDay = null,
}: {
  /** Daily aggregated tracked data; can be empty (e.g. only degraded snapshots). */
  chartData: DailyPricePoint[];
  view: ChartView;
  /** Google route history strictly before the first tracked day (Flight view only). */
  routePoints: { day: string; routeHistory: number }[];
  /** Google typical range (Flight view only). */
  band: { low: number; high: number } | null;
  /** The picked hotel's name, or that it is each day's cheapest. */
  hotelLabel: string;
  selectedFlightKey: string | null;
  selectedFlightLabel?: string;
  /** Bought sides, each marked on its own day (see withPurchaseDays). */
  purchases?: Purchase[];
  /** The price the alert waits for, when it watches this view's side. */
  alert?: number | null;
  /** Today, while these flights are being checked: the day keeps its place until its price lands. */
  checkingDay?: string | null;
}) {
  if (trackedData.length === 0) {
    return (
      <div className={styles.emptyChart}>
        <Pictogram icon={Clock} tone="mute" />
        <p>{checkingDay ? "Their first price goes here" : "No price history yet"}</p>
      </div>
    );
  }

  const isFlight = view === "flight";
  // Google's data lives in the Flight view only; other views plot tracked days.
  const baseRows: ChartRow[] = isFlight ? mergeRouteHistory(trackedData, routePoints) : trackedData;
  // A purchase day with no check gets an empty slot so its marker sits on its own date.
  const { rows: purchaseRows, markers } = withPurchaseDays(baseRows, purchases);
  const datedRows = withCheckingDay(purchaseRows, checkingDay, checkingDay ? formatShortDate(checkingDay) : "");
  const awaitsToday = checkingDay !== null && datedRows.length > purchaseRows.length;
  // Days sit at their true distance, and the line breaks where no check ran.
  const chartData: PlacedRow[] = withGaps(datedRows).map((row) => ({ ...row, x: dayNumber(row.day) }));
  const showRoute = isFlight && routePoints.length > 0;
  const showBand = isFlight && band !== null;
  // One line per view: Total draws the total only; Flight and Hotel draw the
  // pick (the cheapest that day when nothing is picked).
  const lineKey = plottedKey(view, selectedFlightKey);
  // Every view fits its own prices: from $0, a $240 drop on a $15,000 trip is a flat line.
  const fitted = fittedDomain(chartData, isFlight ? [lineKey, "routeHistory"] : [lineKey], showBand ? band : null);
  const domain = fitted && withAlertPrice(fitted, alert);
  const showAlert = alert !== null && domain !== undefined && alert >= domain[0] && alert <= domain[1];
  const lowest = lowestPoint(chartData, (row) => row[lineKey]);
  const firstX = chartData[0].x;
  const lastX = chartData[chartData.length - 1].x;
  // The line breaks at every day without a price, a purchase day or a check that missed a side included.
  const priced = chartData.map((row) => row[lineKey] !== undefined);
  const hasGaps = priced.slice(priced.indexOf(true), priced.lastIndexOf(true)).includes(false);

  const chartConfig = {
    total: { label: "Total", color: "var(--wf-ink)" },
    minFlight: { label: selectedFlightLabel ?? "Flight (min)", color: "var(--wf-ink)" },
    selectedFlight: { label: selectedFlightLabel ?? "Selected Flight", color: "var(--wf-ink)" },
    routeHistory: { label: "Route history (Google)", color: "var(--wf-muted)" },
    minHotel: { label: "Hotel (min)", color: "var(--wf-ink)" },
  } satisfies ChartConfig;

  return (
    <ChartContainer config={chartConfig} className={styles.chartContainer}>
      <LineChart accessibilityLayer data={chartData} margin={{ left: 0, right: 8, top: 8, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" vertical={false} syncWithTicks />
        <XAxis
          dataKey="x"
          type="number"
          // One day still needs a width to sit in the middle of.
          domain={firstX === lastX ? [firstX - 1, lastX + 1] : [firstX, lastX]}
          ticks={chartData.filter((row) => row.label).map((row) => row.x)}
          tickFormatter={(x) => chartData.find((row) => row.x === x)?.label ?? ""}
          tickLine={false}
          axisLine={false}
          tickMargin={8}
          fontSize={12}
          interval="preserveStartEnd"
          minTickGap={32}
        />
        <YAxis
          tickLine={false}
          axisLine={false}
          tickMargin={4}
          tickFormatter={(v) => `$${Number(v).toLocaleString("en-US")}`}
          fontSize={12}
          width={56}
          domain={domain}
          ticks={domain && fittedTicks(domain)}
        />
        <ChartTooltip
          cursor={false}
          content={
            <ChartTooltipContent
              labelFormatter={(_, payload) => (payload[0]?.payload as ChartRow | undefined)?.label}
              formatter={(value, name, item) => {
                // The plotted line names the day's provider.
                const provider =
                  name === lineKey ? ((item as { payload?: DailyPricePoint })?.payload?.provider ?? null) : null;
                return (
                  <span>
                    {chartConfig[name as keyof typeof chartConfig]?.label}:{" "}
                    <strong>${Number(value).toLocaleString()}</strong>
                    {provider ? <span className={styles.tooltipProvider}> via {providerLabel(provider)}</span> : null}
                  </span>
                );
              }}
            />
          }
        />
        {/* Google's typical range for this route (Flight view only). */}
        {showBand && band && (
          <ReferenceArea y1={band.low} y2={band.high} fill="var(--wf-soft)" fillOpacity={0.8} ifOverflow="extendDomain" />
        )}
        {showAlert && <ReferenceLine y={alert} stroke="var(--wf-blue)" strokeWidth={2} strokeDasharray="6 4" />}
        {/* A bought side's purchase day ("Flights bought · $512"). */}
        {markers.map((marker) => (
          <ReferenceLine
            key={marker.label}
            x={dayNumber(marker.day)}
            stroke="var(--wf-ink)"
            strokeWidth={2}
            strokeDasharray="4 4"
            label={{
              value: marker.label,
              position: marker.position,
              // At the foot of the plot; each later label climbs a line.
              dy: marker.dy,
              fontSize: 12,
              fontWeight: 700,
              fill: "var(--wf-ink)",
            }}
          />
        ))}
        {/* Today's place, held while its price is looked up, so the line doesn't rescale when it lands. */}
        {awaitsToday && checkingDay && (
          <ReferenceLine
            x={dayNumber(checkingDay)}
            stroke="var(--wf-muted)"
            strokeWidth={2}
            strokeDasharray="2 5"
            label={{
              value: "Checking",
              position: "insideTopRight",
              fontSize: 12,
              fontWeight: 700,
              fill: "var(--wf-muted)",
            }}
          />
        )}
        {/* No line animates: every read of the trip would draw it from the start again. */}
        {/* Google's route history before tracking began: dashed, muted. */}
        {showRoute && (
          <Line
            dataKey="routeHistory"
            type="monotone"
            stroke="var(--color-routeHistory)"
            strokeWidth={2}
            strokeDasharray="4 4"
            dot={false}
            connectNulls
            isAnimationActive={false}
          />
        )}
        {/* Days with no check: a thin dotted link, not a price. */}
        {hasGaps && (
          <Line
            dataKey={lineKey}
            type="linear"
            stroke="var(--wf-muted)"
            strokeWidth={2}
            strokeDasharray="2 5"
            dot={false}
            activeDot={false}
            tooltipType="none"
            connectNulls
            isAnimationActive={false}
          />
        )}
        <Line
          dataKey={lineKey}
          type="linear"
          stroke={`var(--color-${lineKey})`}
          strokeWidth={3}
          dot={{ r: 3, fill: `var(--color-${lineKey})`, strokeWidth: 0 }}
          isAnimationActive={false}
        />
        {lowest && (
          <ReferenceDot
            x={lowest.point.x}
            y={lowest.value}
            ifOverflow="visible"
            // Over the day dots, and its own circle: ChartContainer clears the stroke of Recharts' dots.
            zIndex={1000}
            shape={({ cx, cy }: { cx?: number; cy?: number }) => (
              <circle cx={cx} cy={cy} r={6} fill="var(--wf-surface)" stroke="var(--wf-ink)" strokeWidth={3} />
            )}
          />
        )}
      </LineChart>
    </ChartContainer>
  );
}

/** The chart's legend: one entry per drawn line, plus the lowest and alert prices. */
function ChartLegend({
  view,
  flightLabel,
  hotelLabel,
  showRoute,
  showBand,
  lowest,
  alert,
}: Readonly<{
  view: ChartView;
  flightLabel: string;
  hotelLabel: string;
  showRoute: boolean;
  showBand: boolean;
  lowest: { price: number; label: string } | null;
  alert: number | null;
}>) {
  if (view === "total" && !lowest && alert === null) return null;
  return (
    <div className={styles.legend} data-testid="chart-legend">
      {view !== "total" && (
        <span>
          <i className={styles.legendLine} aria-hidden="true" />
          {view === "flight" ? flightLabel : hotelLabel}
        </span>
      )}
      {lowest && (
        <span>
          <i className={styles.legendLowest} aria-hidden="true" />
          Lowest {formatPrice(lowest.price)}, {lowest.label}
        </span>
      )}
      {alert !== null && (
        <span>
          <i className={styles.legendAlert} aria-hidden="true" />
          Alert below {formatMoney(alert)}
        </span>
      )}
      {view === "flight" && showRoute && (
        <span>
          <i className={styles.legendDashed} aria-hidden="true" />
          Route history (Google)
        </span>
      )}
      {view === "flight" && showBand && (
        <span>
          <i className={styles.legendBand} aria-hidden="true" />
          Route typical range
        </span>
      )}
    </div>
  );
}

/** Says that the prices beside it are being looked up. The hero's copy is the one read aloud. */
function CheckingNote({ announce = false }: Readonly<{ announce?: boolean }>) {
  return (
    <span className={styles.checking} role={announce ? "status" : undefined}>
      <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
      {CHECKING_PRICE}
    </span>
  );
}

function PriceTrend({ trend }: { trend: { percent: string; down: boolean } }) {
  const magnitude = trend.percent.replace(/^[-+]/, "");
  return (
    <span
      className={`${styles.delta} ${trend.down ? "" : styles.deltaUp}`}
      aria-label={`${trend.down ? "Down" : "Up"} ${magnitude} since the previous check`}
    >
      <Pictogram icon={trend.down ? ArrowDown : ArrowUp} tone={trend.down ? "go" : "hold"} className={styles.deltaIcon} />
      {trend.percent} since the last check
    </span>
  );
}

/** One flight segment: flight number, route with times, duration. */
function SegmentRow({
  segment,
}: {
  segment: ApiFlightSegment;
}) {
  const airlineName = getAirlineName(segment.carrier_code);
  const duration = segment.duration_minutes
    ? formatDuration(segment.duration_minutes)
    : null;
  const depTime = segment.departure_time ? formatFlightTime(segment.departure_time) : "—";
  const arrTime = segment.arrival_time ? formatFlightTime(segment.arrival_time) : "—";
  const flightNum = segment.flight_number || (segment.carrier_code ? `${segment.carrier_code}` : "—");

  return (
    <div className={styles.leg}>
      <span className={styles.legFlight}>
        <b>{flightNum}</b>
        <small>{airlineName}</small>
      </span>
      <span className={styles.legRoute}>
        <span>
          {segment.departure_airport || "—"} {depTime}
        </span>
        <span aria-hidden="true"> → </span>
        <span className={styles.srOnly}> to </span>
        <span>
          {segment.arrival_airport || "—"} {arrTime}
        </span>
      </span>
      {duration && <span className={styles.legDuration}>{duration}</span>}
    </div>
  );
}

/** An itinerary (outbound or return): its segments and the layovers between them. */
function ItinerarySection({
  itinerary,
  isReturn,
}: {
  itinerary: ApiFlightItinerary;
  isReturn?: boolean;
}) {
  const segments = itinerary.segments || [];
  if (segments.length === 0) return null;

  const totalDuration = itinerary.total_duration_minutes
    ? formatDuration(itinerary.total_duration_minutes)
    : null;

  return (
    <div className={styles.itinerary}>
      <h4 className={styles.itineraryHeader}>
        {isReturn ? "Return" : "Outbound"}
        {totalDuration && <span>{totalDuration} total</span>}
      </h4>
      {segments.map((segment, idx) => {
        // Calculate layover label from previous segment (city + code + duration).
        const layover = idx > 0 ? layoverLabel(segments[idx - 1], segment) : null;
        return (
          <React.Fragment key={`${segment.flight_number || idx}`}>
            {layover && <span className={styles.layover}>{layover}</span>}
            <SegmentRow segment={segment} />
          </React.Fragment>
        );
      })}
    </div>
  );
}

/**
 * Render a "dep → arr" time range, falling back to a dash when empty.
 * Extracted so the component tree avoids nested template literals.
 */
function formatTimeRange(dep: string | null | undefined, arr: string | null | undefined): string {
  if (!dep && !arr) return "—";
  if (dep && arr) return `${dep} → ${arr}`;
  return dep ?? arr ?? "—";
}

/** Failed reads in a row after which the pricing poll gives up. */
const MAX_PRICING_MISSES = 3;
const PRICING_STOPPED = "Couldn't update this trip's prices. Reload the page to try again.";

function resolveTripErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 404) return "Trip not found";
    return err.detail || "Failed to load trip";
  }
  return "Failed to load trip";
}

/** An arrival time with the days it lands after takeoff: "4:35 PM +1". */
function arrivalText(departure: string | null | undefined, arrival: string | null | undefined): string | null {
  if (!arrival) return null;
  const days = arrivalDays(departure, arrival);
  return days ? `${formatFlightTime(arrival)} ${days}` : formatFlightTime(arrival);
}

/**
 * Extract display data from a flight offer for rendering
 */
function extractFlightDisplayData(flight: ApiFlightOffer) {
  const outbound = flight.itineraries?.[0];
  const returnItinerary = flight.itineraries?.[1];
  const firstSegment = outbound?.segments?.[0];
  const returnFirstSegment = returnItinerary?.segments?.[0];
  const returnLastSegment = returnItinerary?.segments?.length
    ? returnItinerary.segments[returnItinerary.segments.length - 1]
    : null;
  const outboundLastSegment = outbound?.segments?.length
    ? outbound.segments[outbound.segments.length - 1]
    : null;

  return {
    outbound,
    returnItinerary,
    firstSegment,
    returnFirstSegment,
    returnLastSegment,
    outboundLastSegment,
    airlineName: firstSegment?.carrier_code
      ? getAirlineName(firstSegment.carrier_code)
      : (flight.airline_name ?? getAirlineName(flight.airline_code) ?? "Unknown"),
    outboundDepTime: (() => {
      const t = firstSegment?.departure_time ?? flight.departure_time;
      return t ? formatFlightTime(t) : null;
    })(),
    outboundArrTime: (() => {
      return arrivalText(
        firstSegment?.departure_time ?? flight.departure_time,
        outboundLastSegment?.arrival_time ?? flight.arrival_time,
      );
    })(),
    returnDepTime: returnFirstSegment?.departure_time
      ? formatFlightTime(returnFirstSegment.departure_time)
      : null,
    returnArrTime: arrivalText(returnFirstSegment?.departure_time, returnLastSegment?.arrival_time),
  };
}

type FlightSortKey = "airline" | "time" | "stops" | "price";
type SortDir = "asc" | "desc";

type SortButtonProps = Readonly<{
  label: string;
  sortKey: FlightSortKey;
  activeKey: FlightSortKey;
  direction: SortDir;
  onSort: (key: FlightSortKey) => void;
}>;

/** A "Sort by" option; the active one shows its direction and flips on press. */
function SortButton({ label, sortKey, activeKey, direction, onSort }: SortButtonProps) {
  const isActive = activeKey === sortKey;
  return (
    <button
      type="button"
      className={styles.sortButton}
      aria-pressed={isActive}
      onClick={() => onSort(sortKey)}
    >
      <span>{label}</span>
      {isActive &&
        (direction === "asc" ? (
          <ArrowUp className={styles.sortArrow} aria-hidden="true" />
        ) : (
          <ArrowDown className={styles.sortArrow} aria-hidden="true" />
        ))}
    </button>
  );
}

/** Secondary carrier code for the layered AirlineChip when a flight is multi-carrier. */
function secondaryCarrierCode(flight: ApiFlightOffer): string | null {
  if (multiCarrierSubtitle(flight) === null) return null;
  const segments = (flight.itineraries ?? []).flatMap((it) => it.segments ?? []);
  const primary = segments[0]?.carrier_code ?? null;
  for (const s of segments) {
    if (s.carrier_code && s.carrier_code !== primary) return s.carrier_code;
  }
  return null;
}

type OfferKind = "flight" | "hotel";

/** Confirmation after a remove; the same copy as mobile. */
const OFFER_REMOVED_MESSAGE = "Removed from tracking. Restore it from trip settings.";
type RemoveOfferHandler = (kind: OfferKind, offerKey: string) => void;

/**
 * "Remove from tracking" in an expanded offer row. Absent when the server gave
 * the offer no stable_key (it can't be removed).
 */
function RemoveOfferButton({
  kind,
  offerKey,
  label,
  isRemoving,
  onRemove,
}: Readonly<{
  kind: OfferKind;
  offerKey: string | null | undefined;
  /** What the row shows for the offer, so the action names it. */
  label: string;
  isRemoving: boolean;
  onRemove: RemoveOfferHandler;
}>) {
  if (!offerKey) return null;
  return (
    <Button
      type="button"
      variant="outline"
      className={styles.removeOfferButton}
      aria-label={`Remove ${label} from tracking`}
      disabled={isRemoving}
      onClick={() => onRemove(kind, offerKey)}
    >
      <EyeOff className="h-4 w-4" aria-hidden="true" />
      Remove from tracking
    </Button>
  );
}

/** The labelled Details / Hide toggle for an offer row's panel. */
function DetailsButton({
  isExpanded,
  controls,
  label,
  onToggle,
}: Readonly<{ isExpanded: boolean; controls: string; label: string; onToggle: () => void }>) {
  const word = isExpanded ? "Hide" : "Details";
  return (
    <Button
      type="button"
      variant="ghost"
      className={styles.detailsButton}
      aria-expanded={isExpanded}
      aria-controls={controls}
      aria-label={`${word}: ${label}`}
      onClick={onToggle}
    >
      {word}
      <ChevronDown className={`h-4 w-4 ${isExpanded ? styles.chevronUp : ""}`} aria-hidden="true" />
    </Button>
  );
}

function FlightRow({
  flight,
  isSelected,
  isExpanded,
  onSelect,
  onToggleDetails,
  isRemoving,
  onRemove,
}: {
  flight: ApiFlightOffer;
  isSelected: boolean;
  isExpanded: boolean;
  onSelect: (stableKey: string) => void;
  onToggleDetails: (stableKey: string) => void;
  isRemoving: boolean;
  onRemove: RemoveOfferHandler;
}) {
  const stableKey = flightStableKey(flight);
  const panelId = `flight-panel-${useId()}`;
  const displayData = extractFlightDisplayData(flight);
  const {
    airlineName,
    outboundDepTime,
    outboundArrTime,
    returnDepTime,
    returnArrTime,
    returnFirstSegment,
    outbound,
    returnItinerary,
  } = displayData;

  const outboundTimes = formatTimeRange(outboundDepTime, outboundArrTime);
  const returnTimes = formatTimeRange(returnDepTime, returnArrTime);
  const badge = stopsBadge(flight);
  const subtitle = multiCarrierSubtitle(flight);
  const secondary = secondaryCarrierCode(flight);
  const primaryCode = outbound?.segments?.[0]?.carrier_code ?? flight.airline_code;
  const hasReturnLine = Boolean(returnFirstSegment || flight.round_trip_total);
  const price = formatPrice(flight.price);

  return (
    <div className={`${styles.orow} ${isSelected ? styles.orowOn : ""}`}>
      {/* The row's pick control: selects this flight for the total. */}
      <button
        type="button"
        role="radio"
        aria-checked={isSelected}
        className={styles.orowPick}
        onClick={() => onSelect(stableKey)}
      >
        <span className={styles.radio} aria-hidden="true" />
        <AirlineChip carrierCode={primaryCode} secondaryCode={secondary} />
        <span className={styles.oinfo}>
          <span className={styles.oname}>
            <b>{airlineName}</b>
            <span className={badge.tone === "success" ? styles.stopsNon : styles.stops}>{badge.label}</span>
            {isSelected && <span className={styles.pickTag}>Your pick</span>}
          </span>
          {subtitle && <small title={subtitle}>{subtitle}</small>}
          <small>
            {hasReturnLine && "Out "}
            {outboundTimes}
          </small>
          {returnFirstSegment && (
            <small>
              <span>Return</span> {returnTimes}
            </small>
          )}
          {/* Round-trip price without an itemized return leg (e.g. Google
              Flights lists departing options at the round-trip total): say the
              return is included instead of silently showing outbound only. */}
          {!returnFirstSegment && flight.round_trip_total && (
            <small>
              <span>Return</span> <span>Included in price</span>
            </small>
          )}
        </span>
        <span className={styles.oamt}>{price}</span>
      </button>
      <DetailsButton
        isExpanded={isExpanded}
        controls={panelId}
        label={`${airlineName} ${price}`}
        onToggle={() => onToggleDetails(stableKey)}
      />

      {isExpanded && (
        <div id={panelId} className={styles.oexp}>
          {outbound && <ItinerarySection itinerary={outbound} />}
          {returnItinerary && (
            <>
              <ItinerarySection itinerary={returnItinerary} isReturn />
              {flight.round_trip_total && (
                <p data-testid="return-option-qualifier" className={styles.oexpNote}>
                  Same-airline return option — Google prices this trip as a
                  round-trip total.
                </p>
              )}
            </>
          )}
          {!returnItinerary && flight.round_trip_total && (
            <div data-testid="return-included-note" className={styles.itinerary}>
              <h4 className={styles.itineraryHeader}>Return</h4>
              <p className={styles.oexpNote}>
                Included in the round-trip price — this source doesn&apos;t
                itemize return flight details.
              </p>
            </div>
          )}
          {subtitle && (
            <p data-testid="operated-by-note" className={styles.oexpNote}>
              {subtitle} — segments of this itinerary are flown by different
              airlines.
            </p>
          )}
          <RemoveOfferButton
            kind="flight"
            offerKey={flight.stable_key}
            label={`${airlineName} ${price}`}
            isRemoving={isRemoving}
            onRemove={onRemove}
          />
        </div>
      )}
    </div>
  );
}

function OffersFetching({ kind }: Readonly<{ kind: OfferKind }>) {
  return (
    <div className={styles.emptyChart} data-testid={kind === "flight" ? "flights-fetching" : "hotels-fetching"}>
      <Loader2 className={`${styles.fetchingIcon} animate-spin`} aria-hidden="true" />
      <p>Fetching latest {kind} prices…</p>
    </div>
  );
}

function FlightsList({
  flights,
  selectedFlightKey,
  expandedFlightKey,
  onSelectFlight,
  onToggleDetails,
  isRemoving,
  onRemove,
  isFetching = false,
}: {
  flights: ApiFlightOffer[];
  selectedFlightKey: string | null;
  expandedFlightKey: string | null;
  onSelectFlight: (stableKey: string) => void;
  onToggleDetails: (stableKey: string) => void;
  isRemoving: boolean;
  onRemove: RemoveOfferHandler;
  isFetching?: boolean;
}) {
  const [sortKey, setSortKey] = useState<FlightSortKey>("price");
  const [sortDir, setSortDir] = useState<SortDir>("asc");

  const handleSort = (key: FlightSortKey) => {
    if (key === sortKey) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("asc");
    }
  };

  const sortedFlights = useMemo(() => {
    const getValue = (f: ApiFlightOffer): number | string => {
      const data = extractFlightDisplayData(f);
      switch (sortKey) {
        case "airline":
          return (data.airlineName || "").toLowerCase();
        case "time": {
          const first = data.outbound?.segments?.[0]?.departure_time;
          return first ?? "";
        }
        case "stops":
          return f.stops ?? 0;
        case "price":
          return parsePrice(f.price) ?? Number.POSITIVE_INFINITY;
      }
    };
    const arr = [...flights];
    arr.sort((a, b) => {
      const va = getValue(a);
      const vb = getValue(b);
      if (va < vb) return sortDir === "asc" ? -1 : 1;
      if (va > vb) return sortDir === "asc" ? 1 : -1;
      return 0;
    });
    return arr;
  }, [flights, sortKey, sortDir]);

  if (flights.length === 0) {
    if (isFetching) {
      return <OffersFetching kind="flight" />;
    }
    return (
      <div className={styles.emptyChart}>
        <Pictogram icon={Plane} tone="mute" />
        <p>No flight offers available</p>
      </div>
    );
  }

  return (
    <>
      <div className={styles.sortRow}>
        <span>Sort by</span>
        <SortButton label="Airline" sortKey="airline" activeKey={sortKey} direction={sortDir} onSort={handleSort} />
        <SortButton label="Time" sortKey="time" activeKey={sortKey} direction={sortDir} onSort={handleSort} />
        <SortButton label="Stops" sortKey="stops" activeKey={sortKey} direction={sortDir} onSort={handleSort} />
        <SortButton label="Price" sortKey="price" activeKey={sortKey} direction={sortDir} onSort={handleSort} />
      </div>
      <div role="radiogroup" aria-label="Flights" className={styles.offerList}>
        {sortedFlights.map((flight) => {
          const stableKey = flightStableKey(flight);
          return (
            <FlightRow
              key={flight.id}
              flight={flight}
              isSelected={stableKey === selectedFlightKey}
              isExpanded={stableKey === expandedFlightKey}
              onSelect={onSelectFlight}
              onToggleDetails={onToggleDetails}
              isRemoving={isRemoving}
              onRemove={onRemove}
            />
          );
        })}
      </div>
    </>
  );
}

function HotelRow({
  hotel,
  isPicked,
  isCheapest,
  isPicking,
  isExpanded,
  onPick,
  onToggleDetails,
  isRemoving,
  onRemove,
  nights,
}: {
  hotel: ApiHotelOffer;
  /** The hotel the user picked. */
  isPicked: boolean;
  isCheapest: boolean;
  isPicking: boolean;
  isExpanded: boolean;
  onPick: (hotel: ApiHotelOffer) => void;
  onToggleDetails: (stableKey: string) => void;
  isRemoving: boolean;
  onRemove: RemoveOfferHandler;
  nights: number;
}) {
  const stableKey = hotelStableKey(hotel);
  const panelId = `hotel-panel-${useId()}`;
  const facts = [
    hotel.rating ? renderStars(hotel.rating) : null,
    nights > 0 ? `${formatPrice((parsePrice(hotel.price) ?? 0) / nights)} / night` : null,
  ].filter(Boolean);
  return (
    <div className={`${styles.orow} ${isPicked ? styles.orowOn : ""}`}>
      <button
        type="button"
        role="radio"
        aria-checked={isPicked}
        className={styles.orowPick}
        disabled={!hotel.stable_key}
        // Not `disabled` while a pick saves: that would drop the keyboard focus.
        aria-disabled={isPicking || !hotel.stable_key}
        onClick={() => !isPicked && !isPicking && onPick(hotel)}
      >
        <span className={styles.radio} aria-hidden="true" />
        <HotelPhoto alt={hotel.name} />
        <span className={styles.oinfo}>
          <span className={styles.oname}>
            <b>{hotel.name}</b>
            {isPicked && <span className={styles.pickTag}>Your pick</span>}
            {isCheapest && !isPicked && <span className={styles.cheapestTag}>Cheapest</span>}
          </span>
          {facts.length > 0 && <small>{facts.join(", ")}</small>}
        </span>
        <span className={styles.oamt}>
          {formatPrice(hotel.price)}
          {nights > 0 && <small>{nights} nights</small>}
        </span>
      </button>
      {/* Only a removable hotel has a panel to expand. */}
      {hotel.stable_key && (
        <DetailsButton
          isExpanded={isExpanded}
          controls={panelId}
          label={hotel.name}
          onToggle={() => onToggleDetails(stableKey)}
        />
      )}
      {isExpanded && hotel.stable_key && (
        <div id={panelId} className={styles.oexp}>
          <RemoveOfferButton
            kind="hotel"
            offerKey={hotel.stable_key}
            label={hotel.name}
            isRemoving={isRemoving}
            onRemove={onRemove}
          />
        </div>
      )}
    </div>
  );
}

function HotelsList({
  hotels,
  pickedHotelKey,
  cheapestHotelId,
  expandedHotelKey,
  onPickHotel,
  isPicking,
  onToggleDetails,
  isRemoving,
  onRemove,
  nights,
  isFetching = false,
}: {
  hotels: ApiHotelOffer[];
  /** The saved pick's stable_key; null while the trip tracks the cheapest. */
  pickedHotelKey: string | null;
  cheapestHotelId: string | null;
  expandedHotelKey: string | null;
  /** Save a hotel as the pick, or null to track the cheapest. */
  onPickHotel: (hotel: ApiHotelOffer | null) => void;
  isPicking: boolean;
  onToggleDetails: (stableKey: string) => void;
  isRemoving: boolean;
  onRemove: RemoveOfferHandler;
  nights: number;
  isFetching?: boolean;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  if (hotels.length === 0) {
    if (isFetching) {
      return <OffersFetching kind="hotel" />;
    }
    return (
      <div className={styles.emptyChart}>
        <Pictogram icon={BedDouble} tone="mute" />
        <p>No hotel offers available</p>
        {pickedHotelKey !== null && (
          <button
            type="button"
            data-testid="hotel-track-cheapest"
            disabled={isPicking}
            className="mt-3 font-bold underline underline-offset-[3px]"
            onClick={() => onPickHotel(null)}
          >
            Track the cheapest
          </button>
        )}
      </div>
    );
  }

  return (
    <>
    <div ref={listRef} tabIndex={-1} role="radiogroup" aria-label="Hotels" className={`${styles.offerList} ${styles.hotelList}`}>
      {hotels.map((hotel) => {
        const stableKey = hotelStableKey(hotel);
        return (
          <HotelRow
            key={hotel.id}
            hotel={hotel}
            isPicked={pickedHotelKey !== null && hotel.stable_key === pickedHotelKey}
            isCheapest={hotel.id === cheapestHotelId}
            isPicking={isPicking}
            isExpanded={stableKey === expandedHotelKey}
            onPick={onPickHotel}
            onToggleDetails={onToggleDetails}
            isRemoving={isRemoving}
            onRemove={onRemove}
            nights={nights}
          />
        );
      })}
    </div>
    {pickedHotelKey !== null && (
      <button
        type="button"
        data-testid="hotel-track-cheapest"
        disabled={isPicking}
        className="mt-3 font-bold underline underline-offset-[3px]"
        onClick={() => {
          // This button goes away with the pick.
          listRef.current?.focus();
          onPickHotel(null);
        }}
      >
        Track the cheapest
      </button>
    )}
    </>
  );
}

const TRIP_BAND_FALLBACK = <SignBand title="Trip" back={{ href: "/trips", label: "Trips" }} />;

/** A multi-city trip's flights while the flag is off: the last price, no live prices. */
function FlightsPaused({ price, at }: Readonly<{ price: string | null; at: string | null }>) {
  let last: string | null = null;
  if (price != null) last = at ? `Last price ${formatPrice(price)} on ${formatLocalShortDate(at)}` : `Last price ${formatPrice(price)}`;
  return (
    <div className="grid gap-1 py-3" data-testid="flights-paused">
      <p className="font-extrabold">Flight prices for this trip are paused</p>
      {last && <p className="text-sm text-[var(--wf-muted)]">{last}</p>}
    </div>
  );
}

function ErrorState({
  error,
  onBack,
  board,
}: {
  error: string;
  onBack: () => void;
  /** In the redesigned page. */
  board: boolean;
}) {
  const body = error === "Trip not found" ? "It may have been deleted." : "Go back to your trips and try again.";
  if (board) {
    return (
      <div className={boardStyles.page} data-scroll="page">
        <BoardBand chat={null} />
        <div className={boardStyles.shell}>
          <h1 className={boardStyles.name}>{error}</h1>
          <div className={boardStyles.notice} role="alert">
            <span>{body}</span>
            <button type="button" className={boardStyles.noticeButton} onClick={onBack}>
              Back to trips
            </button>
          </div>
        </div>
        <BoardTabs chat={null} />
      </div>
    );
  }
  return (
    <>
      {TRIP_BAND_FALLBACK}
      <div className={styles.page}>
        <section className={`${styles.panel} ${styles.errorState}`}>
          <EmptyState
            icon={AlertTriangle}
            tone="stop"
            title={error}
            body={body}
            action={
              <Button variant="outline" onClick={onBack}>
                <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Back to trips
              </Button>
            }
          />
        </section>
      </div>
    </>
  );
}

export default function TripDetailPage({
  params,
}: Readonly<{
  params: Promise<{ tripId: string }>;
}>) {
  const router = useRouter();
  const { tripId } = use(params);

  const [trip, setTrip] = useState<TripDetail | null>(null);
  const [priceHistory, setPriceHistory] = useState<PriceSnapshot[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isPickingHotel, setIsPickingHotel] = useState(false);
  const [selection, dispatchSelection] = useReducer(selectionReducer, EMPTY_SELECTION);
  const [offersTab, setOffersTab] = useState<"flights" | "hotels">("flights");
  const [requestedChartView, setRequestedChartView] = useState<ChartView>("total");
  const [isRemovingOffer, setIsRemovingOffer] = useState(false);
  const [markRequest, setMarkRequest] = useState<MarkBoughtRequest | null>(null);
  const [purchaseRequest, setPurchaseRequest] = useState<PurchaseRequest | null>(null);
  const [bookKind, setBookKind] = useState<PurchaseKind | null>(null);
  const [isMarking, setIsMarking] = useState(false);
  const [undoingId, setUndoingId] = useState<string | null>(null);
  const features = useFeatures();
  // The leg being saved (a pick or a grouping change), and whether the server
  // refused picking (the flag went off): the page then shows the old list.
  const [busyLegId, setBusyLegId] = useState<string | null>(null);
  const [legsRefused, setLegsRefused] = useState(false);
  // The pick being saved. The rows show it over whatever the server last said.
  const [pendingPick, setPendingPick] = useState<{ legId: string; key: string | null } | null>(null);

  // Failed reads in a row while a ticket is being priced (see the poll below).
  const [pricingMisses, setPricingMisses] = useState(0);

  const applyDetail = useCallback((data: { trip: TripDetail; price_history: PriceSnapshot[] }) => {
    setTrip(data.trip);
    setPriceHistory(data.price_history);
    // Any answer from the server, a saved pick included, starts a stopped poll again.
    setPricingMisses(0);
    dispatchSelection({
      type: "offersLoaded",
      snapshot: offerSnapshot(data.price_history, trackedSides(data.trip)),
    });
  }, []);

  // showLoading=true is the initial load: a failure replaces the page with
  // ErrorState. false is a background refetch (after a remove, a refresh, an
  // SSE update) over a page already on screen: a failure is a toast and the
  // current view stays. quiet is a timed poll, which tries again on its next
  // tick, so one failed read says nothing. Returns whether the read landed.
  // A read overtaken by the answer to a pick or grouping change would put the old one back: it is dropped.
  const legChanges = useRef(0);
  const fetchTripDetails = useCallback(async (showLoading = true, quiet = false): Promise<boolean> => {
    const changesBefore = legChanges.current;
    try {
      if (showLoading) {
        setIsLoading(true);
      }
      const response = await api.trips.getDetails(tripId);
      if (legChanges.current !== changesBefore) return true;
      setError(null);
      applyDetail(response.data);
      return true;
    } catch (err) {
      if (showLoading) {
        setError(resolveTripErrorMessage(err));
      } else if (!quiet) {
        toast.error(resolveTripErrorMessage(err));
      }
      return false;
    } finally {
      if (showLoading) {
        setIsLoading(false);
      }
    }
  }, [tripId, applyDetail]);

  useEffect(() => {
    fetchTripDetails();
  }, [fetchTripDetails]);

  // One row per flight, with a saved pick, when the flag is on and the server
  // priced this trip by ticket. Otherwise the page is the combinations list.
  const ticketBasisKey =
    features.multiCityTrips && !legsRefused && trip?.track_flights !== false ? (trip?.flight_basis_key ?? null) : null;
  const onTicketPath = ticketBasisKey !== null;

  // While a ticket, or a hotel the user changed, is being priced, read trip detail every 3 seconds. A read
  // that lands replaces the trip, which schedules the next one; a failed read
  // leaves the trip as it was, so the miss count schedules it instead. After
  // MAX_PRICING_MISSES failures in a row (a lost session, a deleted trip) the
  // page says so once and stops.
  const pricingNow = onTicketPath && isPricing(trip?.tickets ?? []);
  const hotelChecking = trip?.hotel_check === "checking";
  const awaitingCheck = pricingNow || hotelChecking;
  useEffect(() => {
    if (!awaitingCheck || pricingMisses >= MAX_PRICING_MISSES) return;
    const timer = setTimeout(async () => {
      const landed = await fetchTripDetails(false, true);
      if (!landed) setPricingMisses((misses) => misses + 1);
    }, 3000);
    return () => clearTimeout(timer);
  }, [awaitingCheck, trip, pricingMisses, fetchTripDetails]);
  useEffect(() => {
    if (pricingMisses === MAX_PRICING_MISSES) toast.error(PRICING_STOPPED);
  }, [pricingMisses]);

  // The flights the verdict and chart describe (see shownBasisKey). Adjusted during render.
  const [settledBasisKey, setSettledBasisKey] = useState<string | null>(null);
  if (!pricingNow && settledBasisKey !== ticketBasisKey) setSettledBasisKey(ticketBasisKey);
  const seriesKey = shownBasisKey(priceHistory, ticketBasisKey, settledBasisKey, pricingNow);

  // From the tap until the new flights' prices are in. Every panel says so together, and
  // changes once more when they land.
  const savingPick = pendingPick !== null;
  const showHotelChecking = hotelChecking && pricingMisses < MAX_PRICING_MISSES;
  const checkRunning = pricingNow && pricingMisses < MAX_PRICING_MISSES;
  const checking = savingPick || busyLegId !== null || checkRunning;
  // Today keeps its place on the new flights' line. The last pick's line has no use for one.
  const checkingDay =
    checkRunning && busyLegId === null && seriesKey === ticketBasisKey ? localDayKey(new Date().toISOString()) : null;

  // The page shows the price as it lands, so the check needs no toast.
  const muteTripToasts = useSSEContextOptional()?.muteTripToasts;
  useEffect(() => {
    if (!awaitingCheck || !muteTripToasts) return;
    return muteTripToasts(tripId);
  }, [awaitingCheck, muteTripToasts, tripId]);

  const legRequest = useCallback(
    async (legId: string, call: () => Promise<{ trip: TripDetail; price_history: PriceSnapshot[] }>) => {
      setBusyLegId(legId);
      try {
        const data = await call();
        legChanges.current += 1;
        applyDetail(data);
      } catch (err) {
        // The save may have gone through without its answer: read what the server has.
        void fetchTripDetails(false, true);
        if (err instanceof ApiError && err.status === 409) {
          toast.error(err.detail);
          setLegsRefused(true);
          await features.refresh();
        } else {
          toast.error(err instanceof ApiError ? err.detail : "Couldn't save that. Try again");
        }
      } finally {
        setBusyLegId(null);
        setPendingPick(null);
      }
    },
    [applyDetail, features, fetchTripDetails],
  );
  const handlePick = useCallback(
    (legId: string, key: string | null) => {
      setPendingPick({ legId, key });
      return legRequest(legId, () => api.trips.pickFlight(tripId, legId, key));
    },
    [legRequest, tripId],
  );
  const handleGrouping = useCallback(
    (legId: string, separate: boolean) =>
      legRequest(legId, () => api.trips.setLegGrouping(tripId, legId, separate)),
    [legRequest, tripId],
  );

  // The flights drawn beside the tracked ones. What is being saved: a set's id, or the keys of one being added.
  const [savingCompared, setSavingCompared] = useState<string | null>(null);
  const changeCompared = async (what: string, call: Promise<{ trip: TripDetail; price_history: PriceSnapshot[] }>) => {
    setSavingCompared(what);
    try {
      const data = await call;
      legChanges.current += 1;
      applyDetail(data);
      return true;
    } catch (err) {
      void fetchTripDetails(false, true);
      toast.error(err instanceof ApiError ? err.detail : "Couldn't save that. Try again");
      return false;
    } finally {
      setSavingCompared(null);
    }
  };
  const loadCompared = useCallback((chosen: Record<string, string>) => api.trips.comparedOptions(tripId, chosen), [tripId]);

  // Listen for SSE price updates for this trip
  const sseContext = useSSEContextOptional();
  const priceUpdates = sseContext?.priceUpdates;
  const lastUpdateRef = useRef<string | null>(null);

  useEffect(() => {
    if (!priceUpdates || !tripId) return;

    // Find the latest price update for this trip
    const tripUpdate = priceUpdates.find((u) => u.trip_id === tripId);
    if (!tripUpdate) return;

    // Only refetch if this is a new update (compare updated_at timestamp)
    if (tripUpdate.updated_at === lastUpdateRef.current) return;
    lastUpdateRef.current = tripUpdate.updated_at;

    // Skip if we're already loading initial data (avoid duplicate fetches)
    if (isLoading) return;

    // Refetch trip details to get the full snapshot with offers
    // Don't show loading skeleton during refresh - keep existing UI visible
    fetchTripDetails(false).then(() => {
      // Stop the spinner once data is fetched
      setIsRefreshing(false);
    });
  }, [priceUpdates, tripId, isLoading, fetchTripDetails]);

  const handleStatusToggle = async (checked: boolean) => {
    if (!tripId || !trip) return;
    setIsUpdatingStatus(true);
    const newStatus = checked ? "active" : "paused";
    try {
      await api.trips.updateStatus(tripId, newStatus);
      setTrip((prev) => (prev ? { ...prev, status: newStatus } : prev));
      toast.success(newStatus === "active" ? "Tracking resumed" : "Tracking paused");
      // Refetch trip detail so the server-computed verdict updates immediately
      // (e.g. clearing "Tracking is paused" on resume or showing it on pause).
      await fetchTripDetails(false);
    } catch (err) {
      if (err instanceof ApiError) {
        toast.error(err.detail || "Failed to update trip status");
      } else {
        toast.error("Failed to update trip status");
      }
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  const saveAlert = async (prefs: AlertPrefs): Promise<boolean> => {
    if (!tripId) return false;
    try {
      await api.trips.update(tripId, { notification_prefs: prefs });
    } catch (err) {
      toast.error(err instanceof ApiError ? err.detail : "Couldn't save that. Try again");
      return false;
    }
    toast.success(prefs.email_enabled ? "Alert saved" : "Alert turned off");
    await fetchTripDetails(false);
    return true;
  };

  const handleRename = async (name: string): Promise<boolean> => {
    try {
      await api.trips.update(tripId, { name });
    } catch (err) {
      toast.error(err instanceof ApiError ? err.detail : "Couldn't save that. Try again");
      return false;
    }
    setTrip((prev) => (prev ? { ...prev, name } : prev));
    toast.success("Trip renamed");
    return true;
  };

  const handleDelete = async () => {
    if (!tripId) return;
    setIsDeleting(true);
    try {
      await api.trips.delete(tripId);
      toast.success("Trip deleted");
      router.push("/trips");
    } catch (err) {
      if (err instanceof ApiError) {
        toast.error(err.detail || "Failed to delete trip");
      } else {
        toast.error("Failed to delete trip");
      }
      setIsDeleting(false);
    }
  };

  const handleRemoveOffer = async (kind: OfferKind, offerKey: string) => {
    setIsRemovingOffer(true);
    try {
      await api.trips.excludeOffer(tripId, kind, offerKey);
      toast.success(OFFER_REMOVED_MESSAGE);
      // The API drops the offer from the trip's checks and reprices them;
      // refetch, and the selection carries over (see carrySelection).
      await fetchTripDetails(false);
    } catch (err) {
      if (err instanceof ApiError) {
        toast.error(err.detail || "Failed to remove from tracking");
      } else {
        toast.error("Failed to remove from tracking");
      }
    } finally {
      setIsRemovingOffer(false);
    }
  };

  // The pick shows at once; the server's answer replaces it.
  const handlePickHotel = async (hotel: ApiHotelOffer | null) => {
    if (!trip || isPickingHotel || (hotel && !hotel.stable_key)) return;
    const pick = hotel?.stable_key ? { key: hotel.stable_key, name: hotel.name } : null;
    setIsPickingHotel(true);
    legChanges.current += 1;
    applyDetail(withHotelPick({ trip, price_history: priceHistory }, pick));
    try {
      const data = await api.trips.pickHotel(tripId, pick?.key ?? null);
      legChanges.current += 1;
      applyDetail(data);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.detail : "Couldn't save that. Try again");
      // The save may have gone through without its answer: read what the server has.
      await fetchTripDetails(false, true);
    } finally {
      setIsPickingHotel(false);
    }
  };

  const handleMarkBought = async (kind: PurchaseKind, draft: PurchaseDraft) => {
    setIsMarking(true);
    try {
      await api.trips.markBought(tripId, purchaseBody(kind, draft, markRequest?.offerKey));
      toast.success(PURCHASE_COPY[kind].marked);
      setMarkRequest(null);
      // The side leaves the trip's prices and offers; refetch, as a remove does.
      await fetchTripDetails(false);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.detail || MARK_FAILED : MARK_FAILED);
      if (err instanceof ApiError && closesMarkForm(err)) {
        // The trip changed elsewhere (already bought, side no longer
        // tracked): show what the server has. Otherwise the form stays open
        // with what was typed, to fix or retry.
        setMarkRequest(null);
        await fetchTripDetails(false);
      }
    } finally {
      setIsMarking(false);
    }
  };

  /** The trip as the server has it now, for the purchase sheet. Null when it can't be read. */
  const reloadTrip = async (): Promise<TripDetail | null> => {
    try {
      const { data } = await api.trips.getDetails(tripId);
      legChanges.current += 1;
      setError(null);
      applyDetail(data);
      return data.trip;
    } catch (err) {
      toast.error(resolveTripErrorMessage(err));
      return null;
    }
  };

  const handleUndoPurchase = async (purchase: Purchase) => {
    setUndoingId(purchase.id);
    try {
      await api.trips.undoPurchase(tripId, purchase.id);
      toast.success(PURCHASE_COPY[purchase.kind].undone);
      await fetchTripDetails(false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        // Already undone (elsewhere, or a stale page): show what the server has.
        await fetchTripDetails(false);
      } else {
        toast.error(err instanceof ApiError ? err.detail || UNDO_FAILED : UNDO_FAILED);
      }
    } finally {
      setUndoingId(null);
    }
  };

  // For the panel shown before the first price: when a check last started here,
  // and the tickets the last finished one was for.
  const [lastCheckAt, setLastCheckAt] = useState(0);
  const [checkedIds, setCheckedIds] = useState<string | null>(null);

  const handleRefresh = async () => {
    if (!tripId) return;
    setIsRefreshing(true);

    try {
      const refreshResponse = await api.trips.refresh(tripId);
      const refreshGroupId = refreshResponse.data.refresh_group_id;
      setLastCheckAt(Date.now());
      toast.success("Refresh started - prices will update automatically");

      // Poll refresh-status so we can surface upstream failures to the user.
      // The workflow raises on SearchApi errors (and does NOT save a snapshot),
      // so we need this signal — there's no other channel that tells the UI
      // "the fetch failed" vs. "the fetch found nothing".
      // With no price yet the page says a check is running, so wait for it to end.
      const waitMs = trip && noPriceYet(trip, priceHistory) ? INITIAL_FETCH_WINDOW_MS : undefined;
      pollRefreshStatus(refreshGroupId, waitMs)
        .then(() => trip && setCheckedIds(ticketIds(trip)))
        .catch(stopRefreshSpinner);
    } catch (err) {
      const specific = refreshErrorCopy(err);
      if (specific) {
        toast.error(specific.message);
      } else if (err instanceof ApiError) {
        toast.error(err.detail || "Failed to refresh trip");
      } else {
        toast.error("Failed to refresh trip");
      }
      setIsRefreshing(false);
    }
  };

  // Flipped on unmount so in-flight poll loops stop instead of hitting the
  // API (and calling setState) for up to 60s after navigating away.
  const pollAbortedRef = useRef(false);
  useEffect(() => {
    pollAbortedRef.current = false;
    return () => {
      pollAbortedRef.current = true;
    };
  }, []);

  const stopRefreshSpinner = useCallback(() => setIsRefreshing(false), []);

  // Handle one refresh-status result: returns true when polling should stop.
  const settleRefreshStatus = useCallback(
    async (status: { status: string; error?: string | null }) => {
      if (status.status === "completed") {
        // Refetch directly — SSE also delivers the snapshot, but the
        // stream can be expired/disconnected, so don't depend on it.
        await fetchTripDetails(false);
        stopRefreshSpinner();
        return true;
      }
      if (status.status === "failed") {
        toast.error(
          status.error
            ? `Price refresh failed: ${status.error}`
            : "Price refresh failed. Please try again in a moment."
        );
        stopRefreshSpinner();
        return true;
      }
      // "running" / "pending" — keep polling.
      return false;
    },
    [fetchTripDetails, stopRefreshSpinner]
  );

  const pollRefreshStatus = useCallback(
    async (refreshGroupId: string, maxPollMs = 60_000) => {
      const POLL_INTERVAL_MS = 2_000;
      const INITIAL_DELAY_MS = 500;
      const MAX_NOT_FOUND = 3;
      const deadline = Date.now() + maxPollMs;
      let first = true;
      let notFoundCount = 0;

      while (Date.now() < deadline) {
        await new Promise((resolve) =>
          setTimeout(resolve, first ? INITIAL_DELAY_MS : POLL_INTERVAL_MS)
        );
        if (pollAbortedRef.current) return;
        first = false;
        try {
          const { data: status } = await api.trips.getRefreshStatus(refreshGroupId);
          notFoundCount = 0;
          if (await settleRefreshStatus(status)) return;
        } catch (err) {
          // The endpoint may briefly 404 while Temporal registers the
          // workflow — tolerate a few, but a persistent 404 means the
          // workflow doesn't exist (e.g. history already purged): stop.
          // Other transient failures: keep polling until the deadline.
          if (err instanceof ApiError && err.status === 404) {
            notFoundCount += 1;
            if (notFoundCount >= MAX_NOT_FOUND) {
              stopRefreshSpinner();
              return;
            }
          }
        }
      }
      // Timed out waiting for completion — stop the spinner and stay quiet.
      // SSE will still deliver the snapshot if/when it lands.
      stopRefreshSpinner();
    },
    [settleRefreshStatus, stopRefreshSpinner]
  );

  // Creating a trip kicks off an initial PriceCheckWorkflow server-side with
  // the deterministic id `price-check-<tripId>`. When the page loads a
  // just-created trip that has no snapshots yet, surface that in-flight fetch
  // instead of a bare "No offers" state: show the refreshing indicator and
  // poll until it lands. Recency-gated so an old snapshot-less trip doesn't
  // spin on every visit.
  const initialFetchPollStarted = useRef(false);
  useEffect(() => {
    if (initialFetchPollStarted.current) return;
    if (isLoading || !trip) return;
    if (priceHistory.length > 0) return;
    if (trip.status.toLowerCase() !== "active") return;
    const createdAt = Date.parse(trip.created_at ?? "");
    if (!Number.isFinite(createdAt) || Date.now() - createdAt > INITIAL_FETCH_WINDOW_MS) return;
    initialFetchPollStarted.current = true;
    setIsRefreshing(true);
    // For as long as the check may still be running, so the page never says it
    // found nothing while it is still looking. Mobile's initialFetchPollBudgetMs.
    const remaining = INITIAL_FETCH_WINDOW_MS - Math.max(0, Date.now() - createdAt);
    pollRefreshStatus(`price-check-${tripId}`, Math.max(remaining, 60_000))
      .then(() => setCheckedIds(ticketIds(trip)))
      .catch(stopRefreshSpinner);
  }, [isLoading, trip, priceHistory, tripId, pollRefreshStatus, stopRefreshSpinner]);

  const handleBack = useCallback(() => {
    router.push("/trips");
  }, [router]);

  const [confirmDelete, setConfirmDelete] = useState(false);
  // The assistant, open or closed apart from the home page's.
  const {
    isExpanded: isChatOpen,
    isHydrated: isChatHydrated,
    setExpanded: setChatOpen,
  } = useChatExpanded(false, "vacation-tracker-trip-chat-expanded");
  const [question, setQuestion] = useState<AskedQuestion | null>(null);
  const clearQuestion = useCallback(() => setQuestion(null), []);
  const [chatBusy, setChatBusy] = useState(false);
  const ask = (text: string) => {
    setQuestion({ text });
    setChatOpen(true);
  };
  const refetchTrip = useCallback(() => void fetchTripDetails(false), [fetchTripDetails]);

  // One tracking definition for the whole page (verdict, chart views, summary, legend, tabs).
  const { trackFlights, trackHotels } = trackedSides(trip);
  // Hidden once flights aren't tracked (never tracked, or bought).
  const routeInsights = useMemo(
    () => latestRouteInsights(priceHistory, { trackFlights }),
    [priceHistory, trackFlights]
  );

  // Price-history chart data. Tracked days are aggregated once here so the
  // header legend and the chart agree on what Google's data adds to the Flight view.
  const trackedChartData = useMemo(
    () =>
      // On the ticket path the chart starts again with the current flights.
      seriesKey
        ? aggregateDailyPriceHistory(flightSeries(priceHistory, seriesKey), {
            bothSides: trackFlights && trackHotels,
          })
        : aggregateDailyPriceHistory(priceHistory, {
            selectedFlightKey: selection.selectedFlightId,
            bothSides: trackFlights && trackHotels,
          }),
    [priceHistory, selection.selectedFlightId, seriesKey, trackFlights, trackHotels]
  );
  // The hotel's own days: its price stands whatever flights a check was for.
  const hotelDays = useMemo(
    () => aggregateDailyPriceHistory(priceHistory.map((check) => ({ ...check, flight_price: null, total_price: null }))),
    [priceHistory]
  );
  const routePoints = useMemo(
    () => routeHistoryPoints(routeInsights, trackedChartData[0]?.day ?? null),
    [routeInsights, trackedChartData]
  );
  const routeTypicalBand = useMemo(() => routeBand(routeInsights), [routeInsights]);
  const chartViews = availableChartViews({
    trackFlights: trackFlights,
    trackHotels,
  });
  const chartView: ChartView = chartViews.includes(requestedChartView)
    ? requestedChartView
    : chartViews[0];
  const purchases = trip?.purchases ?? [];
  // Every side bought or never tracked: records only, no prices. The API's
  // rule (raw flags), shared with the trip list and mobile.
  const allBooked = nothingLeftToTrack(trip);

  if (isLoading || !features.ready) {
    return <TripDetailLoading />;
  }

  if (error) {
    return <ErrorState error={error} onBack={handleBack} board={features.tripDetailV2} />;
  }

  if (!trip) {
    return <ErrorState error="Trip not found" onBack={handleBack} board={features.tripDetailV2} />;
  }

  // Nights: the hotel's own stay when set, else the trip's dates.
  const nights = (() => {
    const checkIn = trip.hotel_prefs?.check_in ?? trip.depart_date;
    const checkOut = trip.hotel_prefs?.check_in ? trip.hotel_prefs?.check_out : trip.return_date;
    if (!checkIn || !checkOut) return 0;
    const d = new Date(checkIn);
    const r = new Date(checkOut);
    return Math.max(0, Math.round((r.getTime() - d.getTime()) / 86400000));
  })();
  const isMultiCity = (trip.tickets ?? []).some((ticket) => ticket.kind === "multi_city");
  // Flag off with a multi-city ticket: no flight prices, the hotel alone.
  const flightsPaused = Boolean(trip.flights_paused);

  const flightPriceValue = parsePrice(trip.current_flight_price);
  const hotelPriceValue = parsePrice(trip.current_hotel_price);

  // Both lists come from one check, the one the selection was seeded from (see offerSnapshot).
  const latestOffers = tripOffers(priceHistory, trip);

  // Derive effective prices from selections (fall back to aggregate minimum)
  const pickedHotel = trip.picked_hotel ?? null;
  const selectedHotel = trackedHotel(latestOffers.hotels, pickedHotel);
  const hotelNote = trackHotels
    ? (hotelCheckNote(hotelChecking && !showHotelChecking ? "waiting" : trip.hotel_check) ?? missingHotelNote(latestOffers.hotels, pickedHotel))
    : null;
  // The old flight selection does not apply to tickets: legs carry their picks.
  const selectedFlightKey = onTicketPath ? null : selection.selectedFlightId;
  const selectedFlight = selectedFlightKey
    ? latestOffers.flights.find((f) => flightStableKey(f) === selectedFlightKey)
    : null;

  const effectiveHotelPrice = selectedHotel ? parsePrice(selectedHotel.price) : hotelNote ? null : hotelPriceValue;
  const effectiveFlightPrice = selectedFlight ? parsePrice(selectedFlight.price) : flightPriceValue;
  // On the ticket path the legs carry the flights: "Lufthansa LH459 + Austrian OS73".
  const ticketFlightsLabel = onTicketPath
    ? flightsLabel(
        (pendingPick ? withPick(trip, pendingPick.legId, pendingPick.key) : trip).legs ?? [],
        (code) => getAirlineName(code),
      )
    : null;
  const selectedFlightLabel = selectedFlight ? flightDisplayLabel(selectedFlight) : (ticketFlightsLabel ?? undefined);
  const selectedHotelLabel = selectedHotel?.name ?? pickedHotel?.name ?? undefined;
  // One set of pick names for the hero breakdown and the verdict strip.
  const pair = pairLabels({
    trackFlights,
    trackHotels,
    flightLabel: selectedFlightLabel,
    hotelLabel: selectedHotelLabel,
  });
  // A tracked side with no price (a failed ticket, an unlisted pick, or a
  // hotel stay awaiting a fresh check) has no combined total: one side alone
  // is not the trip's price.
  const ticketPriceMissing = onTicketPath && trackFlights && effectiveFlightPrice == null;
  const hotelPriceMissing = trackHotels && hasHotelStay(trip) && effectiveHotelPrice == null;
  // A new pick with no fare listed for it yet: the last total stays, muted, until its check lands.
  const priceUpdating = pricingNow && (trip.tickets ?? []).some((t) => t.status === "pricing" && t.price == null);
  // Until the server answers, or with no fare known, the price shown is the last pick's.
  const lastPicksPrice = savingPick || priceUpdating;
  let effectiveTotalPrice: number | null;
  if (flightsPaused) effectiveTotalPrice = effectiveHotelPrice;
  else if (ticketPriceMissing || hotelPriceMissing || hotelNote) effectiveTotalPrice = null;
  else if (effectiveFlightPrice != null && effectiveHotelPrice != null)
    // To the cent: an alert at the same price must read as equal.
    effectiveTotalPrice = Math.round((effectiveFlightPrice + effectiveHotelPrice) * 100) / 100;
  else effectiveTotalPrice = effectiveFlightPrice ?? effectiveHotelPrice;

  // No check has priced anything: one panel instead of empty prices, chart and lists.
  const awaitingFirstPrice = noPriceYet(trip, priceHistory);

  const isActive = trip.status.toLowerCase() === "active";

  // Calculate trend from price history (API returns descending order - newest first)
  // The picked pair's price in the newest check vs. the check before.
  const trend = pairTrend(priceHistory, {
    selectedFlightKey: selection.selectedFlightId,
    trackFlights,
    trackHotels,
    flightBasisKey: ticketBasisKey,
  });

  // The mark form starts from the current pick: the name and price the hero shows,
  // or what the sellers just opened ask.
  const sideForSale = (kind: PurchaseKind): SideForSale =>
    kind === "flight"
      ? {
          name: selectedFlightLabel ?? null,
          price: selectedFlight?.price ?? (lastPicksPrice ? null : effectiveFlightPrice),
          offerKey: selectedFlight?.stable_key ?? null,
        }
      : {
          name: selectedHotelLabel ?? null,
          price: selectedHotel?.price ?? effectiveHotelPrice,
          offerKey: selectedHotel?.stable_key ?? null,
        };
  const openMarkBought = (kind: PurchaseKind, paid?: number) => {
    const { name, price, offerKey } = sideForSale(kind);
    setMarkRequest({ kind, draft: purchaseDraft({ label: name, price: paid ?? price }, new Date()), offerKey });
  };
  // The sellers are asked for the flights and hotel the server has, so not while a pick is being priced.
  const canBook = (kind: PurchaseKind) => (kind === "flight" ? !checking && !pricingNow : !isPickingHotel);
  const tracksSide = (kind: PurchaseKind) => (kind === "flight" ? trackFlights : trackHotels);
  // The line follows these flights only once each is picked and the new pick is priced;
  // until then it is each day's cheapest, whichever flights those were.
  const chartFlightLabel =
    selectedFlight || (!pendingPick && seriesKey === ticketBasisKey && (trip.legs ?? []).every((leg) => leg.picked_key))
      ? selectedFlightLabel
      : undefined;
  const chartHotelLabel = pickedHotel ? (selectedHotelLabel ?? "Your hotel") : "Cheapest hotel";
  const chartLowest = lowestPoint(
    trackedChartData,
    (row) => row[plottedKey(chartView, selectedFlightKey)],
  );
  const chartAlert = alertPrice(trip, chartView, { trackFlights, trackHotels });
  const nowValue =
    chartView === "flight" ? effectiveFlightPrice : chartView === "hotel" ? effectiveHotelPrice : effectiveTotalPrice;
  const record = (purchase: Purchase) => (
    <div key={purchase.id} className={styles.sideRow}>
      <PurchaseRecord purchase={purchase} onUndo={handleUndoPurchase} isUndoing={undoingId !== null} />
    </div>
  );

  const selectedAirline = selectedFlight ? extractFlightDisplayData(selectedFlight).airlineName : null;
  const sideRows = PURCHASE_KINDS.map((kind) => {
    const purchase = purchaseOf(purchases, kind);
    if (purchase) return record(purchase);
    if (!tracksSide(kind)) return null;
    const isFlight = kind === "flight";
    const name = isFlight ? pair.flightLabel : pair.hotelLabel;
    const price = isFlight ? effectiveFlightPrice : effectiveHotelPrice;
    const detail = isFlight
      ? selectedAirline && name
      : nights > 0 && price != null && `${nights} nights, ${formatPrice(price / nights)} / night`;
    return (
      <div key={kind} className={`${styles.sideRow} ${styles.side}`}>
        <Pictogram icon={isFlight ? Plane : BedDouble} className={styles.sideIcon} />
        <div className={styles.sideText}>
          <small>{isFlight ? "Flights" : "Hotel"}</small>
          <b title={name ?? undefined}>{isFlight ? (selectedAirline ?? name) : name}</b>
          {detail && <small>{detail}</small>}
        </div>
        {isFlight && lastPicksPrice ? (
          <span className={`${styles.sideAmount} ${styles.priceUpdating}`}>{checking ? "Checking" : formatPrice(null)}</span>
        ) : (
          <span className={styles.sideAmount}>{formatPrice(price)}</span>
        )}
        <div className={styles.sideButtons}>
          {/* Kept in place, but off, while a pick is checked: the page doesn't jump. */}
          {price != null && (!isFlight || onTicketPath) && (
            <Button
              type="button"
              disabled={!canBook(kind)}
              className={styles.sideButton}
              data-testid={`book-${kind}`}
              onClick={() => setBookKind(kind)}
            >
              {BOOK_COPY[kind].button}
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            className={styles.sideButton}
            data-testid={`mark-bought-${kind}`}
            onClick={() => openMarkBought(kind)}
          >
            {PURCHASE_COPY[kind].button}
          </Button>
        </div>
      </div>
    );
  });
  // In the combinations list a flight counts as picked once it isn't the cheapest, the default.
  // On the ticket path, picking any leg pins that flight so the total is no longer the cheapest flights.
  const flightsPicked = onTicketPath
    ? anyFlightPicked(trip.legs ?? [])
    : selectedFlightKey !== null &&
      selectedFlightKey !== cheapestFlightKey(offerSnapshot(priceHistory, trackedSides(trip)));
  let heroText = pairLead({
    flights: trackFlights ? flightsPicked : null,
    hotel: trackHotels ? pickedHotel !== null : null,
  });
  if (flightsPaused && trackHotels) heroText = "Hotel only";

  // The verdict is about the trip's saved picks. In the combinations list a pick is
  // only looked at, never saved, so the verdict stays about the cheapest.
  const verdictNames = onTicketPath || !flightsPicked ? pair : { flightLabel: null, hotelLabel: null };
  const showsChat = !allBooked && isChatHydrated;

  const trackingLabel = isActive ? "Tracking on" : trip.status.toLowerCase() === "paused" ? "Tracking paused" : "Tracking off";
  const statusWord = trip.status.toLowerCase();
  const bandActions = (
    <>
      <span className={styles.tracking}>
        <Switch
          id="tracking"
          aria-labelledby="tracking-label"
          checked={isActive}
          onCheckedChange={handleStatusToggle}
          disabled={isUpdatingStatus}
        />
        <label id="tracking-label" htmlFor="tracking" className={styles.trackingLabel}>
          {trackingLabel}
        </label>
      </span>
      {statusWord !== "active" && statusWord !== "paused" && (
        <Chip kind={statusWord === "error" ? "error" : "expired"} icon={AlertTriangle} className={styles.statusChip}>
          {statusWord.charAt(0).toUpperCase() + statusWord.slice(1)}
        </Chip>
      )}
      {/* Nothing left to track: the API refuses a refresh (409 nothing-to-track). */}
      {!allBooked && (
        <Button variant="outline" onClick={handleRefresh} disabled={isRefreshing} title="Refresh prices">
          {isRefreshing ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
          )}
          {isRefreshing ? "Refreshing" : "Refresh"}
        </Button>
      )}
      <Button variant="outline" onClick={() => router.push(`/trips/${tripId}/edit`)} title="Edit trip">
        <Pencil className="h-4 w-4" aria-hidden="true" />
        Edit
      </Button>
      {!allBooked && isChatHydrated && <ChatToggle isExpanded={isChatOpen} onToggle={setChatOpen} />}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" disabled={isDeleting}>
            Actions
            {isDeleting ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-4 w-4" aria-hidden="true" />
            )}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className={menu.menu}>
          <DropdownMenuItem className={menu.item} onClick={() => setConfirmDelete(true)}>
            <Trash2 size={20} aria-hidden="true" />
            Delete trip
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this trip?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete &quot;{trip.name}&quot; and all
              price history.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );

  // After "Book this flight separately": the new price beside the old, with the way back.
  const separatedLeg = findSeparatedLeg(trip.legs ?? [], trip.tickets ?? []);
  const splitNote =
    onTicketPath && trip.separated_from_price != null && flightPriceValue != null && separatedLeg ? (
      <p className={styles.pickNote} data-testid="split-note">
        Booked separately: {formatPrice(flightPriceValue)}. Together it was {formatPrice(trip.separated_from_price)}.{" "}
        <button
          type="button"
          className="font-bold underline underline-offset-[3px]"
          disabled={busyLegId !== null}
          onClick={() => void handleGrouping(separatedLeg.id, false)}
        >
          Undo
        </button>
      </p>
    ) : null;

  const dates = trip.return_date
    ? `${formatShortDate(trip.depart_date)}–${formatShortDate(trip.return_date)}`
    : formatShortDate(trip.depart_date);
  const adults = trip.adults ?? 1;
  const RouteIcon = trip.is_round_trip ? ArrowLeftRight : ArrowRight;
  const slimRoute =
    onTicketPath || isMultiCity ? routeChain(trip.legs ?? []).join(" → ") : `${trip.origin_airport} → ${trip.destination_code}`;

  // The redesign prices flights by ticket, so the old combinations list keeps the old page.
  const showsTripBoard = features.tripDetailV2 && !flightsPaused && (onTicketPath || !trackFlights);

  const firstCheck = (
    <FirstCheck
      trip={trip}
      history={priceHistory}
      trackFlights={trackFlights}
      checking={isRefreshing || isRechecking(trip, checkedIds)}
      lastCheckAt={lastCheckAt}
      onRetry={handleRefresh}
    />
  );
  const tripChat = (
    <TripChat
      tripId={tripId}
      question={question}
      shown={isChatOpen}
      onAsked={clearQuestion}
      onBusyChange={setChatBusy}
      onClose={() => setChatOpen(false)}
      onTripChanged={refetchTrip}
      onTripDeleted={handleBack}
    />
  );
  const bookDialog = (
    <BookDialog
      tripId={tripId}
      kind={bookKind}
      onClose={() => setBookKind(null)}
      onBooked={(kind, paid, listed) => {
        setBookKind(null);
        if (showsTripBoard) setPurchaseRequest({ step: "mark", kind, paid, listed });
        else openMarkBought(kind, paid);
      }}
    />
  );
  const dialogs = (
    <>
      {bookDialog}
      <MarkBoughtDialog
        request={markRequest}
        isSubmitting={isMarking}
        onCancel={() => setMarkRequest(null)}
        onSubmit={handleMarkBought}
      />
    </>
  );

  if (showsTripBoard) {
    return (
      <TripBoard
        trip={pendingPick ? withPick(trip, pendingPick.legId, pendingPick.key) : trip}
        nearby={features.compareWeeks && offersNearby(trip, localToday())}
        sides={{ trackFlights, trackHotels }}
        prices={{ total: effectiveTotalPrice, flight: effectiveFlightPrice, hotel: effectiveHotelPrice }}
        old={lastPicksPrice}
        checking={checking}
        days={trackedChartData}
        compare={
          onTicketPath
            ? {
                history: priceHistory,
                saving: savingCompared,
                load: loadCompared,
                onAdd: (keys) =>
                  changeCompared(
                    keys.join("|"),
                    api.trips.addCompared(
                      tripId,
                      (trip.legs ?? []).map((leg, i) => ({ leg_id: leg.id, key: keys[i] })),
                    ),
                  ),
                onRemove: (id) => changeCompared(id, api.trips.removeCompared(tripId, id)),
                onTrack: (id) => changeCompared(id, api.trips.trackCompared(tripId, id)),
              }
            : null
        }
        hotelDays={hotelDays}
        hotels={latestOffers.hotels}
        hotel={selectedHotel}
        pickedHotel={pickedHotel}
        hotelChecking={showHotelChecking}
        hotelNote={hotelNote}
        nights={nights}
        target={alertPrice(trip, chartViews[0], { trackFlights, trackHotels })}
        busyLegId={busyLegId}
        busy={{
          hotel: isPickingHotel,
          refresh: isRefreshing,
          status: isUpdatingStatus,
          remove: isRemovingOffer,
          delete: isDeleting,
        }}
        splitNote={splitNote}
        allBought={allBooked}
        deadlines={features.cancellationReminders}
        instead={awaitingFirstPrice && !allBooked ? firstCheck : undefined}
        canBook={canBook}
        chat={showsChat ? { open: isChatOpen, toggle: setChatOpen, panel: tripChat } : null}
        onPick={handlePick}
        onGrouping={handleGrouping}
        onPickHotel={(hotel) => void handlePickHotel(hotel)}
        onRemoveHotel={(key) => void handleRemoveOffer("hotel", key)}
        onSaveAlert={saveAlert}
        onRefresh={() => void handleRefresh()}
        onTracking={(on) => void handleStatusToggle(on)}
        onRename={handleRename}
        onDelete={() => void handleDelete()}
        dialogOpen={bookKind !== null}
        purchasing={purchaseRequest !== null}
        onBook={setBookKind}
        onPurchase={setPurchaseRequest}
      >
        {bookDialog}
        {purchaseRequest && (
          <PurchaseSheet
            trip={trip}
            forSale={{
              flight: trackFlights ? sideForSale("flight") : undefined,
              hotel: trackHotels ? sideForSale("hotel") : undefined,
            }}
            deadlines={features.cancellationReminders}
            request={purchaseRequest}
            onReload={reloadTrip}
            onClose={() => setPurchaseRequest(null)}
          />
        )}
      </TripBoard>
    );
  }

  return (
    <>
      <SignBand
        back={{ href: "/trips", label: "Trips" }}
        title={
          <>
            <span className={styles.tripName}>{trip.name}</span>
            {(onTicketPath || isMultiCity) && (trip.legs ?? []).length > 0 ? (
              <span className={styles.od} data-testid="route-chain">
                {routeChain(trip.legs ?? []).map((code, index) => (
                  <React.Fragment key={`${code}-${index}`}>
                    {index > 0 && (
                      <>
                        <ArrowRight className={styles.odIcon} aria-hidden="true" strokeWidth={3} />
                        <span className={styles.srOnly}> to </span>
                      </>
                    )}
                    <span>{code}</span>
                  </React.Fragment>
                ))}
              </span>
            ) : (
              <span className={styles.od}>
                <span>{trip.origin_airport}</span>
                <RouteIcon className={styles.odIcon} aria-hidden="true" strokeWidth={3} />
                <span className={styles.srOnly}>{trip.is_round_trip ? " to and from " : " to "}</span>
                <span>{trip.destination_code}</span>
              </span>
            )}
          </>
        }
        subtitle={
          <span className={styles.facts}>
            <span>{dates}</span>
            {isMultiCity ? (
              <span>{(trip.legs ?? []).length} flights</span>
            ) : (
              nights > 0 && <span>{nights} nights</span>
            )}
            <span>
              {adults} {adults === 1 ? "adult" : "adults"}
            </span>
          </span>
        }
        actions={bandActions}
        slim={{
          title: slimRoute || `${trip.origin_airport} → ${trip.destination_code}`,
          aside: allBooked || lastPicksPrice || effectiveTotalPrice == null ? null : formatPrice(effectiveTotalPrice),
        }}
      />

      {/* data-scroll: the whole page scrolls, band included, at every width (see .main). */}
      <div className={`${styles.page} ${showsChat && isChatOpen ? styles.withChat : ""}`} data-scroll="page">
        <div className={styles.content}>
        {dialogs}

        {allBooked ? (
          // Every side bought or never tracked: the records, no prices.
          <div className={styles.stack}>
            <section className={`${styles.panel} ${styles.pick}`} data-testid="all-booked" aria-labelledby="all-booked-label">
              <p id="all-booked-label" className={styles.allBookedLine}>
                {everythingBookedLine(purchases)}
              </p>
              <p className={styles.pickNote}>Nothing left to track on this trip.</p>
            </section>
            <section className={`${styles.panel} ${styles.sides}`} aria-label="Purchases">
              {sideRows}
            </section>
          </div>
        ) : awaitingFirstPrice ? (
          firstCheck
        ) : (
          <div className={styles.trip}>
            {/* The picked pair's total leads the page. */}
            <section className={`${styles.panel} ${styles.pick}`} data-testid="pair-hero" aria-labelledby="pair-hero-label">
              <div className={styles.pickHead}>
                <span id="pair-hero-label" className={styles.pickLabel}>
                  {heroText}
                </span>
                {(checking || showHotelChecking) && <CheckingNote announce />}
              </div>
              <span className={`${styles.price} ${lastPicksPrice ? styles.priceUpdating : ""}`} data-testid="trip-total">
                {formatPrice(effectiveTotalPrice)}
              </span>
              {hotelNote && (
                <p role="status" className={styles.pickNote} data-testid="hotel-missing">
                  {hotelNote}
                </p>
              )}
              {effectiveTotalPrice != null && trend && !lastPicksPrice && <PriceTrend trend={trend} />}
              {trackFlights && !flightsPaused && (
                <p className={styles.coversNote} data-testid="price-covers">
                  {priceCovers(trip.flight_prefs?.cabin, trip.adults)}
                </p>
              )}
              {splitNote}
              {statusWord !== "expired" && (
                <AlertLine
                  trip={trip}
                  prices={
                    lastPicksPrice || flightsPaused
                      ? { total: null, flight: null, hotel: effectiveHotelPrice }
                      : alertPrices(
                          { total: effectiveTotalPrice, flight: effectiveFlightPrice, hotel: effectiveHotelPrice },
                          { trackFlights, trackHotels },
                        )
                  }
                  onSave={saveAlert}
                />
              )}
            </section>

            <div className={styles.verdictSlot}>
              <PairVerdictStrip
                verdict={priceUpdating || (pricingNow && trip.verdict?.current == null) ? null : (trip.verdict ?? null)}
                {...verdictNames}
                updating={checking}
              >
                {TRIP_QUESTIONS.map((text) => (
                  <Button key={text} variant="outline" size="sm" disabled={chatBusy} onClick={() => ask(text)}>
                    {text}
                  </Button>
                ))}
              </PairVerdictStrip>
            </div>

            {/* What the pick adds up from, each side with its mark-bought action. */}
            <section
              className={`${styles.panel} ${styles.sides} ${sideRows.filter(Boolean).length > 1 ? styles.sidesTwo : ""}`}
              data-testid="pair-breakdown"
              aria-label="Flights and hotel"
            >
              {sideRows}
            </section>

            <section className={`${styles.panel} ${styles.chartPanel}`} aria-labelledby="chart-title">
              <div className={styles.chartHead}>
                <h2 id="chart-title">Price history</h2>
                {chartViews.length > 1 && (
                  <ChartViewSwitch views={chartViews} value={chartView} onChange={setRequestedChartView} />
                )}
                {nowValue != null && !(lastPicksPrice && chartView !== "hotel") && (
                  <span data-testid="now-badge" className={styles.nowBadge}>
                    Now {formatPrice(nowValue)}
                  </span>
                )}
              </div>
              {onTicketPath && (checking || trip.flight_series_since) && (
                <p className={styles.pickNote}>
                  {checking ? (
                    <CheckingNote />
                  ) : (
                    `Tracking these flights since ${formatLocalShortDate(trip.flight_series_since)}`
                  )}
                </p>
              )}
              {trackedChartData.length > 0 && (
                <ChartLegend
                  view={chartView}
                  flightLabel={chartFlightLabel ?? (selectedFlightKey ? "Selected Flight" : "Flight (min)")}
                  hotelLabel={chartHotelLabel}
                  showRoute={routePoints.length > 0}
                  showBand={routeTypicalBand !== null}
                  lowest={chartLowest && { price: chartLowest.value, label: chartLowest.point.label }}
                  alert={chartAlert}
                />
              )}
              <PriceHistoryChart
                chartData={trackedChartData}
                view={chartView}
                routePoints={routePoints}
                band={routeTypicalBand}
                hotelLabel={chartHotelLabel}
                selectedFlightKey={selectedFlightKey}
                selectedFlightLabel={chartFlightLabel}
                purchases={purchases}
                alert={chartAlert}
                checkingDay={checkingDay}
              />
            </section>

            {/* Offers: tabs when tracking both, a plain list of the one side tracked. */}
            <section className={`${styles.panel} ${styles.offersPanel}`} aria-label="Offers">
              {trackFlights && trackHotels ? (
                <div className={styles.tabs}>
                  <button
                    type="button"
                    className={styles.tab}
                    aria-pressed={offersTab === "flights"}
                    onClick={() => setOffersTab("flights")}
                  >
                    <Plane className="h-4 w-4" aria-hidden="true" />
                    Flights
                  </button>
                  <button
                    type="button"
                    className={styles.tab}
                    aria-pressed={offersTab === "hotels"}
                    onClick={() => setOffersTab("hotels")}
                  >
                    <BedDouble className="h-4 w-4" aria-hidden="true" />
                    Hotels
                  </button>
                </div>
              ) : (
                <h2 className={styles.offersTitle}>{trackFlights ? "Flights" : "Hotels"}</h2>
              )}
              {trackFlights && (!trackHotels || offersTab === "flights") && flightsPaused ? (
                <FlightsPaused price={trip.last_flight_price ?? null} at={trip.last_flight_price_at ?? null} />
              ) : trackFlights && (!trackHotels || offersTab === "flights") && onTicketPath ? (
                <LegRows
                  trip={pendingPick ? withPick(trip, pendingPick.legId, pendingPick.key) : trip}
                  busyLegId={busyLegId}
                  onPick={handlePick}
                  onGrouping={handleGrouping}
                  onRetry={() => void handleRefresh()}
                />
              ) : trackFlights && (!trackHotels || offersTab === "flights") ? (
                <FlightsList
                  flights={latestOffers.flights}
                  selectedFlightKey={selectedFlightKey}
                  expandedFlightKey={selection.expandedFlightId}
                  onSelectFlight={(id) => dispatchSelection({ type: "selectFlight", id })}
                  onToggleDetails={(id) => dispatchSelection({ type: "toggleFlightDetails", id })}
                  isRemoving={isRemovingOffer}
                  onRemove={handleRemoveOffer}
                  isFetching={isRefreshing}
                />
              ) : (
                <HotelsList
                  hotels={latestOffers.hotels}
                  pickedHotelKey={pickedHotel?.key ?? null}
                  cheapestHotelId={cheapestHotel(latestOffers.hotels)?.id ?? null}
                  expandedHotelKey={selection.expandedHotelId}
                  onPickHotel={(hotel) => void handlePickHotel(hotel)}
                  isPicking={isPickingHotel}
                  onToggleDetails={(id) => dispatchSelection({ type: "toggleHotelDetails", id })}
                  isRemoving={isRemovingOffer}
                  onRemove={handleRemoveOffer}
                  nights={nights}
                  isFetching={isRefreshing || showHotelChecking}
                />
              )}
            </section>
          </div>
        )}
        </div>
        {/* Mounted while hidden, to keep the conversation. Below expanded it is a drawer. */}
        {showsChat && (
          <div className={styles.chatCell} style={{ display: isChatOpen ? undefined : "none" }}>
            {tripChat}
          </div>
        )}
      </div>
      {showsChat && <FloatingChatToggle isExpanded={isChatOpen} onToggle={setChatOpen} />}
    </>
  );
}

