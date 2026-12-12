"use client";

import React, { use, useReducer, useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  EyeOff,
  Hotel,
  Loader2,
  Pencil,
  Plane,
  RefreshCw,
  Trash2,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import { CartesianGrid, Line, LineChart, ReferenceArea, ReferenceLine, XAxis, YAxis } from "recharts";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import type { TripDetail, PriceSnapshot, ApiFlightOffer, ApiHotelOffer, Purchase, PurchaseKind } from "@/lib/api";
import { api, ApiError } from "@/lib/api";
import { formatPrice, formatShortDate, formatDuration, formatFlightTime, renderStars, formatDateRange, getAirlineName } from "@/lib/format";
import type { ApiFlightItinerary, ApiFlightSegment } from "@/lib/api";
import { useSSEContextOptional } from "@/lib/sse-provider";
import {
  PROVIDER_META,
  aggregateDailyPriceHistory,
  flightStableKey,
  hotelStableKey,
  parsePrice,
  availableChartViews,
  fittedDomain,
  mergeRouteHistory,
  routeBand,
  routeHistoryPoints,
  type ChartRow,
  type ChartView,
  type DailyPricePoint,
} from "@/lib/price-history";
import {
  airlineChip,
  layoverLabel,
  multiCarrierSubtitle,
  operatingCarriers,
  stopsBadge,
} from "@/lib/aurora";
import { AirlineChip } from "@/components/aurora/airline-chip";
import { HotelPhoto } from "@/components/aurora/hotel-photo";
import { PairVerdictStrip } from "@/components/aurora/pair-verdict-strip";
import { ChartViewSwitch } from "@/components/aurora/chart-view-switch";
import { computePairVerdict, latestRouteInsights, pairLabels, pairTrend } from "@/lib/pair-verdict";
import { offerSnapshot, trackedSides, tripOffers } from "@/lib/offer-snapshot";
import { EMPTY_SELECTION, carrySelection, type OfferSelection } from "@/lib/offer-selection";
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
import { MarkBoughtDialog, type MarkBoughtRequest } from "@/components/aurora/mark-bought-dialog";
import { PurchaseRecord } from "@/components/aurora/purchase-record";
import { SignBand } from "@/components/shell/sign-band";
import styles from "./page.module.css";

/**
 * Single source of truth for which flight/hotel are selected and which (if any)
 * row is expanded. Selecting a row also toggles its expansion; selecting a
 * different row moves the expansion. This keeps the interactive screen's state
 * coherent so the selection -> total -> chart recompute stays consistent.
 */
type SelectionState = OfferSelection;
type SelectionAction =
  | { type: "selectFlight"; id: string }
  | { type: "selectHotel"; id: string }
  | { type: "offersLoaded"; snapshot: PriceSnapshot | undefined };

function selectionReducer(state: SelectionState, action: SelectionAction): SelectionState {
  switch (action.type) {
    case "selectFlight":
      return {
        ...state,
        selectedFlightId: action.id,
        expandedFlightId: state.expandedFlightId === action.id ? null : action.id,
      };
    case "selectHotel":
      return {
        ...state,
        selectedHotelId: action.id,
        expandedHotelId: state.expandedHotelId === action.id ? null : action.id,
      };
    case "offersLoaded":
      // Keep each side's pick while it is still listed (see carrySelection).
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

function getStatusVariant(
  status: string
): "default" | "secondary" | "destructive" | "outline" {
  switch (status.toLowerCase()) {
    case "active":
      return "default";
    case "paused":
    case "expired":
      return "secondary";
    case "error":
      return "destructive";
    default:
      return "outline";
  }
}

/** Display label for a provider marker ("fast_flights" → "Fast Flights"). */
function providerLabel(provider: string): string {
  const meta = PROVIDER_META[provider];
  if (meta) return meta.label;
  return provider
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function PriceHistoryChart({
  chartData: trackedData,
  view,
  routePoints,
  band,
  selectedHotelKey,
  selectedHotelLabel,
  selectedFlightKey,
  selectedFlightLabel,
  nowValue,
  purchases = [],
}: {
  /** Daily aggregated tracked data; can be empty (e.g. only degraded snapshots). */
  chartData: DailyPricePoint[];
  view: ChartView;
  /** Google route history strictly before the first tracked day (Flight view only). */
  routePoints: { day: string; routeHistory: number }[];
  /** Google typical range (Flight view only). */
  band: { low: number; high: number } | null;
  selectedHotelKey: string | null;
  selectedHotelLabel?: string;
  selectedFlightKey: string | null;
  selectedFlightLabel?: string;
  nowValue?: number | null;
  /** Bought sides, each marked on its own day (see withPurchaseDays). */
  purchases?: Purchase[];
}) {
  if (trackedData.length === 0) {
    return (
      <div className={styles.emptyChart}>
        <TrendingUp className={styles.emptyChartIcon} />
        <p>No price history yet</p>
        {nowValue != null && (
          <span data-testid="now-badge" className={styles.nowBadge}>
            Now {formatPrice(nowValue)}
          </span>
        )}
      </div>
    );
  }

  const isTotal = view === "total";
  const isFlight = view === "flight";
  const isHotel = view === "hotel";
  // Google's data lives in the Flight view only; other views plot tracked days.
  const baseRows: ChartRow[] = isFlight ? mergeRouteHistory(trackedData, routePoints) : trackedData;
  // A purchase day with no check gets an empty slot so its marker sits on its own date.
  const { rows: chartData, markers } = withPurchaseDays(baseRows, purchases);
  const showRoute = isFlight && routePoints.length > 0;
  const showBand = isFlight && band !== null;
  // Total keeps Recharts' default scale (unchanged); Flight/Hotel fit their own.
  const domain = isTotal
    ? undefined
    : fittedDomain(
        chartData,
        isFlight ? ["minFlight", "selectedFlight", "routeHistory"] : ["minHotel", "selectedHotel"],
        showBand ? band : null
      );
  // The tooltip names the provider on the hero line: total, or the flight min line.
  const heroKey = isTotal ? "total" : isFlight ? "minFlight" : null;

  const selectedFlightLineLabel = selectedFlightLabel ?? "Selected Flight";
  const selectedHotelLineLabel = selectedHotelLabel ?? "Selected Hotel";

  // Paired lines share a color; line style differentiates min vs. selected.
  const chartConfig = {
    total: { label: "Total", color: "var(--chart-1)" },
    minFlight: { label: "Flight (min)", color: "var(--chart-2)" },
    selectedFlight: { label: selectedFlightLineLabel, color: "var(--chart-2)" },
    routeHistory: { label: "Route history (Google)", color: "var(--chart-2)" },
    minHotel: { label: "Hotel (min)", color: "var(--chart-3)" },
    selectedHotel: { label: selectedHotelLineLabel, color: "var(--chart-3)" },
  } satisfies ChartConfig;

  return (
    <div className={styles.chartWrap}>
      {nowValue != null && (
        <span data-testid="now-badge" className={styles.nowBadge}>
          Now {formatPrice(nowValue)}
        </span>
      )}
      <ChartContainer config={chartConfig} className={styles.chartContainer}>
        <LineChart
          accessibilityLayer
          data={chartData}
          margin={{ left: 0, right: 8, top: 8, bottom: 0 }}
        >
          <CartesianGrid strokeDasharray="3 3" vertical={false} />
          <XAxis
            dataKey="label"
            tickLine={false}
            axisLine={false}
            tickMargin={8}
            fontSize={11}
            interval="preserveStartEnd"
            minTickGap={32}
          />
          <YAxis
            tickLine={false}
            axisLine={false}
            tickMargin={4}
            tickFormatter={(v) => `$${v}`}
            fontSize={11}
            width={45}
            domain={domain}
          />
          <ChartTooltip
            cursor={false}
            content={
              <ChartTooltipContent
                formatter={(value, name, item) => {
                  const isHero = name === heroKey;
                  const provider = isHero
                    ? ((item as { payload?: DailyPricePoint })?.payload?.provider ?? null)
                    : null;
                  return (
                    <span>
                      {chartConfig[name as keyof typeof chartConfig]?.label}:{" "}
                      <strong>${Number(value).toLocaleString()}</strong>
                      {provider ? (
                        <span className={styles.tooltipProvider}>
                          {" "}
                          via {providerLabel(provider)}
                        </span>
                      ) : null}
                    </span>
                  );
                }}
              />
            }
          />
          {/* Google's typical range for this route (Flight view only). */}
          {showBand && band && (
            <ReferenceArea
              y1={band.low}
              y2={band.high}
              fill="var(--chart-2)"
              fillOpacity={0.12}
              ifOverflow="extendDomain"
            />
          )}
          {/* A bought side's purchase day ("Flights bought · $512"). */}
          {markers.map((marker) => (
            <ReferenceLine
              key={marker.label}
              x={marker.x}
              stroke="var(--muted-foreground)"
              strokeDasharray="3 3"
              label={{
                value: marker.label,
                position: marker.position,
                // At the foot of the plot, clear of the Now badge; each later label climbs a line.
                dy: marker.dy,
                fontSize: 11,
                fill: "var(--muted-foreground)",
              }}
            />
          ))}
          {/* Total — bold solid line, stands out from the pairs. */}
          {isTotal && (
            <Line
              dataKey="total"
              type="monotone"
              stroke="var(--color-total)"
              strokeWidth={2.5}
              dot={{ r: 3, fill: "var(--color-total)", strokeWidth: 0 }}
              connectNulls
            />
          )}
          {/* Google's route history before tracking began — dotted. */}
          {showRoute && (
            <Line
              dataKey="routeHistory"
              type="monotone"
              stroke="var(--color-routeHistory)"
              strokeWidth={1.5}
              strokeDasharray="1 4"
              strokeLinecap="round"
              dot={false}
              connectNulls
            />
          )}
          {/* Mins — thin dashed lines. Flight min carries the day dots when it
              is the hero line (Flight view). */}
          {!isHotel && (
            <Line
              dataKey="minFlight"
              type="monotone"
              stroke="var(--color-minFlight)"
              strokeWidth={1.5}
              strokeDasharray="4 4"
              dot={isFlight ? { r: 3, fill: "var(--color-minFlight)", strokeWidth: 0 } : false}
              connectNulls
            />
          )}
          {!isFlight && (
            <Line
              dataKey="minHotel"
              type="monotone"
              stroke="var(--color-minHotel)"
              strokeWidth={1.5}
              strokeDasharray="4 4"
              dot={false}
              connectNulls
            />
          )}
          {/* Selected (flight + hotel) — same color as min, but solid + dots */}
          {!isHotel && selectedFlightKey && (
            <Line
              dataKey="selectedFlight"
              type="monotone"
              stroke="var(--color-selectedFlight)"
              strokeWidth={1.5}
              dot={{ r: 2.5 }}
              connectNulls
            />
          )}
          {!isFlight && selectedHotelKey && (
            <Line
              dataKey="selectedHotel"
              type="monotone"
              stroke="var(--color-selectedHotel)"
              strokeWidth={1.5}
              dot={{ r: 2.5 }}
              connectNulls
            />
          )}
        </LineChart>
      </ChartContainer>
    </div>
  );
}

function PriceTrend({ trend }: { trend: { percent: string; down: boolean } }) {
  return (
    <span
      className={`${styles.trendInline} ${trend.down ? styles.trendDown : styles.trendUp}`}
      aria-label={`${trend.down ? "Down" : "Up"} ${trend.percent.replace(/^[-+]/, "")} since the previous check`}
    >
      {trend.down ? (
        <TrendingDown className="h-3 w-3" aria-hidden="true" />
      ) : (
        <TrendingUp className="h-3 w-3" aria-hidden="true" />
      )}
      {trend.percent}
    </span>
  );
}

/** Render a single flight segment */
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
    <div className={styles.segmentRow}>
      <div className={styles.segmentAirlineCol}>
        <span className={styles.segmentAirline}>{airlineName}</span>
        <span className={styles.segmentFlightNum}>{flightNum}</span>
      </div>
      <div className={styles.segmentTimeCol}>
        <span className={styles.segmentTime}>{depTime}</span>
        <span className={styles.segmentAirport}>{segment.departure_airport || "—"}</span>
      </div>
      <div className={styles.segmentArrowCol}>
        <span className={styles.segmentArrow}>→</span>
      </div>
      <div className={styles.segmentTimeCol}>
        <span className={styles.segmentTime}>{arrTime}</span>
        <span className={styles.segmentAirport}>{segment.arrival_airport || "—"}</span>
      </div>
      <div className={styles.segmentMetaCol}>
        {duration && <span className={styles.segmentDuration}>{duration}</span>}
      </div>
    </div>
  );
}

/** Render an itinerary section (outbound or return) */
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
    <div className={styles.itinerarySection}>
      <div className={styles.itineraryHeader}>
        <span className={styles.itineraryLabel}>{isReturn ? "Return" : "Outbound"}</span>
        {totalDuration && <span className={styles.itineraryDuration}>{totalDuration} total</span>}
      </div>
      {segments.map((segment, idx) => {
        // Calculate layover label from previous segment (city + code + duration).
        const layover = idx > 0 ? layoverLabel(segments[idx - 1], segment) : null;
        return (
          <React.Fragment key={`${segment.flight_number || idx}`}>
            {layover && (
              <div className={styles.layoverRow}>
                <span className={styles.auroraLayoverPill}>{layover}</span>
              </div>
            )}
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

function resolveTripErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 404) return "Trip not found";
    return err.detail || "Failed to load trip";
  }
  return "Failed to load trip";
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
      const t = outboundLastSegment?.arrival_time ?? flight.arrival_time;
      return t ? formatFlightTime(t) : null;
    })(),
    returnDepTime: returnFirstSegment?.departure_time
      ? formatFlightTime(returnFirstSegment.departure_time)
      : null,
    returnArrTime: returnLastSegment?.arrival_time
      ? formatFlightTime(returnLastSegment.arrival_time)
      : null,
  };
}

type FlightSortKey = "airline" | "time" | "stops" | "price";
type SortDir = "asc" | "desc";

type SortHeaderProps = Readonly<{
  label: string;
  sortKey: FlightSortKey;
  activeKey: FlightSortKey;
  direction: SortDir;
  align?: "left" | "right" | "center";
  className?: string;
  onSort: (key: FlightSortKey) => void;
}>;

function getSortAlignClass(align: SortHeaderProps["align"]): string {
  if (align === "right") return styles.sortButtonRight;
  if (align === "center") return styles.sortButtonCenter;
  return "";
}

function SortArrow({ isActive, direction }: Readonly<{ isActive: boolean; direction: SortDir }>) {
  if (!isActive) {
    return <ArrowUpDown className={`${styles.sortArrow} ${styles.sortArrowIdle}`} />;
  }
  return direction === "asc" ? (
    <ArrowUp className={styles.sortArrow} />
  ) : (
    <ArrowDown className={styles.sortArrow} />
  );
}

function SortHeader({ label, sortKey, activeKey, direction, align, className, onSort }: SortHeaderProps) {
  const isActive = activeKey === sortKey;
  const alignClass = getSortAlignClass(align);
  const buttonClass = [styles.sortButton, alignClass, isActive ? styles.sortButtonActive : "", className]
    .filter(Boolean)
    .join(" ");
  return (
    <button
      type="button"
      className={buttonClass}
      onClick={() => onSort(sortKey)}
    >
      <span>{label}</span>
      <SortArrow isActive={isActive} direction={direction} />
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
 * Quiet "Remove from tracking" action in an expanded offer row. Absent when the
 * server gave the offer no stable_key (it can't be removed).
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
    <div className={styles.removeOfferRow}>
      <button
        type="button"
        className={styles.removeOfferButton}
        aria-label={`Remove ${label} from tracking`}
        disabled={isRemoving}
        onClick={() => onRemove(kind, offerKey)}
      >
        <EyeOff className={styles.removeOfferIcon} aria-hidden="true" />
        Remove from tracking
      </button>
    </div>
  );
}

function FlightRow({
  flight,
  isSelected,
  isExpanded,
  onSelect,
  isRemoving,
  onRemove,
}: {
  flight: ApiFlightOffer;
  isSelected: boolean;
  isExpanded: boolean;
  onSelect: (stableKey: string) => void;
  isRemoving: boolean;
  onRemove: RemoveOfferHandler;
}) {
  const stableKey = flightStableKey(flight);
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

  return (
    <div
      className={`${styles.flightCardExpandable} ${isSelected ? styles.flightCardBest : ""} ${subtitle ? styles.flightCardMulti : ""}`}
    >
      {/* Collapsed header — the whole row is one radio control that both selects
          the offer and toggles its expanded itinerary. */}
      <button
        type="button"
        role="radio"
        aria-checked={isSelected}
        aria-expanded={isExpanded}
        className={styles.cardHeader}
        onClick={() => onSelect(stableKey)}
      >
        <div className={`${styles.cardHeaderRow} ${styles.cardHeaderRowMain}`}>
          <span className={styles.flightRadio} aria-hidden="true">
            <span className={`${styles.radioOuter} ${isSelected ? styles.radioSelected : ""}`}>
              {isSelected && <span className={styles.radioInner} />}
            </span>
          </span>
          <span className={styles.headerAirlineCell}>
            <AirlineChip carrierCode={primaryCode} secondaryCode={secondary} />
            <span className={styles.headerAirlineText}>
              <span className={styles.headerAirline}>{airlineName}</span>
              {subtitle && (
                <span className={styles.headerSubtitle} title={subtitle}>
                  {subtitle}
                </span>
              )}
            </span>
          </span>
          <span className={styles.headerTimes}>{outboundTimes}</span>
          <Badge variant={badge.tone === "success" ? "nonstop" : "stop"} className={styles.stopsBadge}>
            {badge.label}
          </Badge>
          <span className={`${styles.cardPrice} ${isSelected ? styles.cardPriceSelected : ""}`}>
            {formatPrice(flight.price)}
          </span>
          <ChevronDown className={`${styles.chevron} ${isExpanded ? styles.chevronUp : ""}`} />
        </div>
        {returnFirstSegment && (
          <div className={`${styles.cardHeaderRowMain} ${styles.cardHeaderRowReturn}`}>
            <span />
            <span className={styles.headerReturnLabel}>Return</span>
            <span className={styles.headerTimes}>{returnTimes}</span>
            <span />
            <span />
            <span />
          </div>
        )}
        {/* Round-trip price without an itemized return leg (e.g. Google
            Flights lists departing options at the round-trip total): say the
            return is included instead of silently showing outbound only. */}
        {!returnFirstSegment && flight.round_trip_total && (
          <div className={`${styles.cardHeaderRowMain} ${styles.cardHeaderRowReturn}`}>
            <span />
            <span className={styles.headerReturnLabel}>Return</span>
            <span className={styles.headerReturnIncluded}>Included in price</span>
            <span />
            <span />
            <span />
          </div>
        )}
      </button>

      {isExpanded && (
        <div className={styles.cardContent}>
          {outbound && <ItinerarySection itinerary={outbound} />}
          {returnItinerary && (
            <>
              <div className={styles.itineraryDivider} />
              <ItinerarySection itinerary={returnItinerary} isReturn />
              {flight.round_trip_total && (
                <p
                  data-testid="return-option-qualifier"
                  className={styles.returnIncludedNote}
                >
                  Same-airline return option — Google prices this trip as a
                  round-trip total.
                </p>
              )}
            </>
          )}
          {!returnItinerary && flight.round_trip_total && (
            <>
              <div className={styles.itineraryDivider} />
              <div data-testid="return-included-note">
                <span className={styles.itineraryLabel}>Return</span>
                <p className={styles.returnIncludedNote}>
                  Included in the round-trip price — this source doesn&apos;t
                  itemize return flight details.
                </p>
              </div>
            </>
          )}
          {subtitle && (
            <p data-testid="operated-by-note" className={styles.operatedByNote}>
              {subtitle} — segments of this itinerary are flown by different
              airlines.
            </p>
          )}
          <RemoveOfferButton
            kind="flight"
            offerKey={flight.stable_key}
            label={`${airlineName} ${formatPrice(flight.price)}`}
            isRemoving={isRemoving}
            onRemove={onRemove}
          />
        </div>
      )}
    </div>
  );
}

function FlightsList({
  flights,
  selectedFlightKey,
  expandedFlightKey,
  onSelectFlight,
  isRemoving,
  onRemove,
  isFetching = false,
}: {
  flights: ApiFlightOffer[];
  selectedFlightKey: string | null;
  expandedFlightKey: string | null;
  onSelectFlight: (stableKey: string) => void;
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
      return (
        <div className={styles.emptyChart} data-testid="flights-fetching">
          <Loader2 className={`${styles.emptyChartIcon} animate-spin`} />
          <p>Fetching latest flight prices…</p>
        </div>
      );
    }
    return (
      <div className={styles.emptyChart}>
        <Plane className={styles.emptyChartIcon} />
        <p>No flight offers available</p>
      </div>
    );
  }

  return (
    <div className={styles.flightsList}>
      <div className={styles.flightsHeaderRow}>
        <span aria-hidden /> {/* radio column */}
        <SortHeader label="Airline" sortKey="airline" activeKey={sortKey} direction={sortDir} onSort={handleSort} />
        <SortHeader label="Time" sortKey="time" activeKey={sortKey} direction={sortDir} align="center" className={styles.timeSortHeader} onSort={handleSort} />
        <SortHeader label="Stops" sortKey="stops" activeKey={sortKey} direction={sortDir} align="center" onSort={handleSort} />
        <SortHeader label="Price" sortKey="price" activeKey={sortKey} direction={sortDir} align="right" onSort={handleSort} />
        <span aria-hidden /> {/* chevron column */}
      </div>
      {sortedFlights.map((flight) => {
        const stableKey = flightStableKey(flight);
        return (
          <FlightRow
            key={flight.id}
            flight={flight}
            isSelected={stableKey === selectedFlightKey}
            isExpanded={stableKey === expandedFlightKey}
            onSelect={onSelectFlight}
            isRemoving={isRemoving}
            onRemove={onRemove}
          />
        );
      })}
    </div>
  );
}

function HotelsList({
  hotels,
  selectedHotelKey,
  expandedHotelKey,
  onSelectHotel,
  isRemoving,
  onRemove,
  nights,
  isFetching = false,
}: {
  hotels: ApiHotelOffer[];
  selectedHotelKey: string | null;
  expandedHotelKey: string | null;
  onSelectHotel: (stableKey: string) => void;
  isRemoving: boolean;
  onRemove: RemoveOfferHandler;
  nights: number;
  isFetching?: boolean;
}) {
  if (hotels.length === 0) {
    if (isFetching) {
      return (
        <div className={styles.emptyChart} data-testid="hotels-fetching">
          <Loader2 className={`${styles.emptyChartIcon} animate-spin`} />
          <p>Fetching latest hotel prices…</p>
        </div>
      );
    }
    return (
      <div className={styles.emptyChart}>
        <Hotel className={styles.emptyChartIcon} />
        <p>No hotel offers available</p>
      </div>
    );
  }

  return (
    <div className={styles.hotelsListCompact}>
      {hotels.map((hotel) => {
        const stableKey = hotelStableKey(hotel);
        const isSelected = stableKey === selectedHotelKey;
        const isExpanded = stableKey === expandedHotelKey;
        return (
          <div key={hotel.id} className={styles.hotelRow}>
            <button
              type="button"
              role="radio"
              aria-checked={isSelected}
              // Only a removable hotel has a panel to expand.
              aria-expanded={hotel.stable_key ? isExpanded : undefined}
              className={`${styles.hotelCardCompact} ${isSelected ? styles.hotelSelected : ""}`}
              onClick={() => onSelectHotel(stableKey)}
            >
              <span className={styles.hotelRadioCompact} aria-hidden="true">
                <span className={`${styles.radioOuter} ${isSelected ? styles.radioSelected : ""}`}>
                  {isSelected && <span className={styles.radioInner} />}
                </span>
              </span>
              <HotelPhoto alt={hotel.name} />
              <span className={styles.hotelNameCompact} title={hotel.name}>
                {hotel.name}
                {hotel.rating && (
                  <span className={styles.hotelRating}>
                    {" "}
                    {renderStars(hotel.rating)}
                  </span>
                )}
              </span>
              <span className={`${styles.hotelPriceCompact} ${isSelected ? styles.hotelPriceSelected : ""}`}>
                {nights > 0 ? (
                  <>
                    <span className={styles.hotelPerNight}>{formatPrice((parsePrice(hotel.price) ?? 0) / nights)} / night</span>
                    <span className={styles.hotelTotalSub}>{formatPrice(hotel.price)}</span>
                  </>
                ) : (
                  formatPrice(hotel.price)
                )}
              </span>
            </button>
            {isExpanded && hotel.stable_key && (
              <div className={styles.hotelPanel}>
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
      })}
    </div>
  );
}

function LoadingSkeleton() {
  return (
    <>
      <SignBand title="Trip" back={{ href: "/trips", label: "Trips" }} />
      <div className={styles.containerCompact}>
        <div className={styles.header}>
          <div className={styles.headerRow1}>
            <Skeleton className="h-10 w-10 rounded-md" />
            <Skeleton className="h-6 w-48" />
            <Skeleton className="h-4 w-32" />
          </div>
          <div className={styles.headerRow2}>
            <Skeleton className="h-8 w-24" />
            <Skeleton className="h-8 w-8" />
            <Skeleton className="h-8 w-8" />
          </div>
        </div>
        <div className={styles.pairHero}>
          <div className={styles.pairHeroLead}>
            <Skeleton className="h-3 w-16" />
            <Skeleton className="h-10 w-36" />
          </div>
          <Skeleton className="h-5 w-64" />
        </div>
        <div className={styles.gridCompact}>
          <Card className={styles.chartCard}>
            <CardContent className={styles.chartCardContent}>
              <Skeleton className="h-[200px] w-full" />
            </CardContent>
          </Card>
        </div>
      </div>
    </>
  );
}

function ErrorState({
  error,
  onBack,
}: {
  error: string;
  onBack: () => void;
}) {
  return (
    <>
      <SignBand title="Trip" back={{ href: "/trips", label: "Trips" }} />
      <div className={styles.container}>
        <div className={styles.errorState}>
          <AlertCircle className="h-12 w-12 text-destructive mb-4" />
          <h2>{error}</h2>
          <Button variant="outline" onClick={onBack}>
            <ArrowLeft className="h-4 w-4 mr-2" /> Back to trips
          </Button>
        </div>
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
  const [selection, dispatchSelection] = useReducer(selectionReducer, EMPTY_SELECTION);
  const [offersTab, setOffersTab] = useState<"flights" | "hotels">("flights");
  const [requestedChartView, setRequestedChartView] = useState<ChartView>("total");
  const [isRemovingOffer, setIsRemovingOffer] = useState(false);
  const [markRequest, setMarkRequest] = useState<MarkBoughtRequest | null>(null);
  const [isMarking, setIsMarking] = useState(false);
  const [undoingId, setUndoingId] = useState<string | null>(null);

  // showLoading=true is the initial load: a failure replaces the page with
  // ErrorState. false is a background refetch (after a remove, a refresh, an
  // SSE update) over a page already on screen: a failure is a toast and the
  // current view stays.
  const fetchTripDetails = useCallback(async (showLoading = true) => {
    try {
      if (showLoading) {
        setIsLoading(true);
      }
      const response = await api.trips.getDetails(tripId);
      setError(null);
      setTrip(response.data.trip);
      setPriceHistory(response.data.price_history);
      dispatchSelection({
        type: "offersLoaded",
        snapshot: offerSnapshot(response.data.price_history, trackedSides(response.data.trip)),
      });
    } catch (err) {
      if (showLoading) {
        setError(resolveTripErrorMessage(err));
      } else {
        toast.error(resolveTripErrorMessage(err));
      }
    } finally {
      if (showLoading) {
        setIsLoading(false);
      }
    }
  }, [tripId]);

  useEffect(() => {
    fetchTripDetails();
  }, [fetchTripDetails]);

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
      setTrip({ ...trip, status: newStatus });
      toast.success(newStatus === "active" ? "Tracking resumed" : "Tracking paused");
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

  const handleRefresh = async () => {
    if (!tripId) return;
    setIsRefreshing(true);

    try {
      const refreshResponse = await api.trips.refresh(tripId);
      const refreshGroupId = refreshResponse.data.refresh_group_id;
      toast.success("Refresh started - prices will update automatically");

      // Poll refresh-status so we can surface upstream failures to the user.
      // The workflow raises on Skiplagged errors (and does NOT save a snapshot),
      // so we need this signal — there's no other channel that tells the UI
      // "the fetch failed" vs. "the fetch found nothing".
      pollRefreshStatus(refreshGroupId).catch(stopRefreshSpinner);
    } catch (err) {
      if (err instanceof ApiError) {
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
    async (refreshGroupId: string) => {
      const POLL_INTERVAL_MS = 2_000;
      const INITIAL_DELAY_MS = 500;
      const MAX_POLL_MS = 60_000;
      const MAX_NOT_FOUND = 3;
      const deadline = Date.now() + MAX_POLL_MS;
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
    pollRefreshStatus(`price-check-${tripId}`).catch(stopRefreshSpinner);
  }, [isLoading, trip, priceHistory, tripId, pollRefreshStatus, stopRefreshSpinner]);

  const handleBack = useCallback(() => {
    router.push("/trips");
  }, [router]);

  // One tracking definition for the whole page (verdict, chart views, summary, legend, tabs).
  const { trackFlights, trackHotels } = trackedSides(trip);
  const pairVerdict = useMemo(
    () =>
      computePairVerdict(priceHistory, {
        selectedFlightKey: selection.selectedFlightId,
        selectedHotelKey: selection.selectedHotelId,
        trackFlights: trackFlights,
        trackHotels: trackHotels,
        now: new Date(),
      }),
    [
      priceHistory,
      selection.selectedFlightId,
      selection.selectedHotelId,
      trackFlights,
      trackHotels,
    ]
  );
  // Hidden once flights aren't tracked (never tracked, or bought).
  const routeInsights = useMemo(
    () => latestRouteInsights(priceHistory, { trackFlights }),
    [priceHistory, trackFlights]
  );

  // Price-history chart data. Tracked days are aggregated once here so the
  // header legend and the chart agree on what Google's data adds to the Flight view.
  const trackedChartData = useMemo(
    () =>
      aggregateDailyPriceHistory(priceHistory, {
        selectedFlightKey: selection.selectedFlightId,
        selectedHotelKey: selection.selectedHotelId,
      }),
    [priceHistory, selection.selectedFlightId, selection.selectedHotelId]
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

  if (isLoading) {
    return <LoadingSkeleton />;
  }

  if (error) {
    return <ErrorState error={error} onBack={handleBack} />;
  }

  if (!trip) {
    return <ErrorState error="Trip not found" onBack={handleBack} />;
  }

  // Calculate nights from trip dates
  const nights = (() => {
    if (!trip.depart_date || !trip.return_date) return 0;
    const d = new Date(trip.depart_date);
    const r = new Date(trip.return_date);
    return Math.max(0, Math.round((r.getTime() - d.getTime()) / 86400000));
  })();

  const flightPriceValue = parsePrice(trip.current_flight_price);
  const hotelPriceValue = parsePrice(trip.current_hotel_price);

  // Both lists come from one check, the one the selection was seeded from (see offerSnapshot).
  const latestOffers = tripOffers(priceHistory, trip);

  // Derive effective prices from selections (fall back to aggregate minimum)
  const selectedHotelKey = selection.selectedHotelId;
  const selectedFlightKey = selection.selectedFlightId;
  const selectedHotel = selectedHotelKey
    ? latestOffers.hotels.find((h) => hotelStableKey(h) === selectedHotelKey)
    : null;
  const selectedFlight = selectedFlightKey
    ? latestOffers.flights.find((f) => flightStableKey(f) === selectedFlightKey)
    : null;

  const effectiveHotelPrice = selectedHotel ? parsePrice(selectedHotel.price) : hotelPriceValue;
  const effectiveFlightPrice = selectedFlight ? parsePrice(selectedFlight.price) : flightPriceValue;
  const selectedFlightLabel = selectedFlight ? flightDisplayLabel(selectedFlight) : undefined;
  const selectedHotelLabel = selectedHotel ? selectedHotel.name ?? undefined : undefined;
  // One set of pick names for the hero breakdown and the verdict strip.
  const pair = pairLabels({
    trackFlights,
    trackHotels,
    flightLabel: selectedFlightLabel,
    hotelLabel: selectedHotelLabel,
  });
  const effectiveTotalPrice =
    effectiveFlightPrice != null && effectiveHotelPrice != null
      ? effectiveFlightPrice + effectiveHotelPrice
      : effectiveFlightPrice ?? effectiveHotelPrice;

  const isActive = trip.status.toLowerCase() === "active";

  // Calculate trend from price history (API returns descending order - newest first)
  // The picked pair's price in the newest check vs. the check before.
  const trend = pairTrend(priceHistory, {
    selectedFlightKey: selection.selectedFlightId,
    selectedHotelKey: selection.selectedHotelId,
    trackFlights,
    trackHotels,
  });

  // The mark form starts from the current pick: the name and price the hero shows.
  const openMarkBought = (kind: PurchaseKind) => {
    const pick =
      kind === "flight"
        ? { label: selectedFlightLabel, price: selectedFlight?.price ?? effectiveFlightPrice, key: selectedFlight?.stable_key }
        : { label: selectedHotelLabel, price: selectedHotel?.price ?? effectiveHotelPrice, key: selectedHotel?.stable_key };
    setMarkRequest({
      kind,
      draft: purchaseDraft({ label: pick.label, price: pick.price }, new Date()),
      offerKey: pick.key ?? null,
    });
  };
  const tracksSide = (kind: PurchaseKind) => (kind === "flight" ? trackFlights : trackHotels);
  const purchaseLines = PURCHASE_KINDS.map((kind) => purchaseOf(purchases, kind))
    .filter((purchase): purchase is Purchase => purchase !== null)
    .map((purchase) => (
      <PurchaseRecord
        key={purchase.id}
        purchase={purchase}
        onUndo={handleUndoPurchase}
        isUndoing={undoingId !== null}
      />
    ));

  return (
    <>
      <SignBand title="Trip" back={{ href: "/trips", label: "Trips" }} />
      <div className={styles.containerCompact}>
        {/* Header */}
        <div className={`${styles.header} ${styles.stickyRegion}`}>
          <div className={styles.headerRow1}>
            <Button
              variant="ghost"
              size="icon"
              onClick={handleBack}
              className={styles.backButton}
            >
              <ArrowLeft className="h-5 w-5" />
            </Button>
            <h1 className={styles.titleCompact}>{trip.name}</h1>
            <span className={styles.headerDivider} />
            <span className={styles.routeCompact}>
              {trip.origin_airport} {trip.is_round_trip ? "↔" : "→"}{" "}
              {trip.destination_code}
            </span>
            <span className={styles.headerDivider} />
            <span className={styles.routeCompact}>
              {trip.return_date
                ? `${formatShortDate(trip.depart_date)}–${formatShortDate(trip.return_date)}`
                : formatShortDate(trip.depart_date)}
            </span>
            {nights > 0 && (
              <>
                <span className={styles.headerDivider} />
                <span className={styles.nightsBadge}>{nights} nights</span>
              </>
            )}
          </div>
          <div className={styles.headerRow2}>
            <div className={styles.trackingToggle}>
              <Switch
                id="tracking"
                checked={isActive}
                onCheckedChange={handleStatusToggle}
                disabled={isUpdatingStatus}
              />
              <Badge variant={getStatusVariant(trip.status)}>
                {trip.status.toUpperCase()}
              </Badge>
            </div>
            {/* Nothing left to track: the API refuses a refresh (409 nothing-to-track). */}
            {!allBooked && (
              <Button
                variant="ghost"
                size="icon"
                onClick={handleRefresh}
                disabled={isRefreshing}
                title="Refresh prices"
              >
                {isRefreshing ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <RefreshCw className="h-4 w-4" />
                )}
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              onClick={() => router.push(`/trips/${tripId}/edit`)}
              title="Edit trip"
            >
              <Pencil className="h-4 w-4" />
            </Button>
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="ghost" size="icon" disabled={isDeleting}>
                  {isDeleting ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Trash2 className="h-4 w-4" />
                  )}
                </Button>
              </AlertDialogTrigger>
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
                  <AlertDialogAction onClick={handleDelete}>
                    Delete
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        </div>

        {/* Pair total hero: the picked flight + hotel's total leads the page,
            with the two prices it adds up from on one quieter line. */}
        {allBooked ? (
          <section className={styles.pairHero} data-testid="all-booked" aria-labelledby="all-booked-label">
            <div className={styles.pairHeroLead}>
              <span id="all-booked-label" className={styles.allBookedLine}>
                {everythingBookedLine(purchases)}
              </span>
            </div>
            <div className={styles.pairHeroFooter}>
              <div className={styles.purchaseLines}>{purchaseLines}</div>
            </div>
          </section>
        ) : (
          <section className={styles.pairHero} data-testid="pair-hero" aria-labelledby="pair-hero-label">
            <div className={styles.pairHeroLead}>
              <span id="pair-hero-label" className={styles.pairHeroLabel}>
                Your pick
              </span>
              <div className={styles.pairHeroTotalRow}>
                <span className={styles.pairHeroTotal} data-testid="trip-total">
                  {formatPrice(effectiveTotalPrice)}
                </span>
                {effectiveTotalPrice != null && trend && <PriceTrend trend={trend} />}
              </div>
            </div>
            <div className={styles.pairBreakdown} data-testid="pair-breakdown">
              {pair.flightLabel !== null && (
                <span className={styles.pairPart}>
                  <Plane className={styles.pairPartIcon} aria-label="Flight" role="img" />
                  <span className={styles.pairPartPrice}>{formatPrice(effectiveFlightPrice)}</span>
                  <span className={styles.pairPartName} title={pair.flightLabel}>
                    {pair.flightLabel}
                  </span>
                </span>
              )}
              {pair.hotelLabel !== null && (
                <span className={styles.pairPart}>
                  {pair.flightLabel !== null && (
                    <span className={styles.pairPlus} aria-hidden="true">
                      +
                    </span>
                  )}
                  <Hotel className={styles.pairPartIcon} aria-label="Hotel" role="img" />
                  <span className={styles.pairPartPrice}>{formatPrice(effectiveHotelPrice)}</span>
                  <span className={styles.pairPartName} title={pair.hotelLabel}>
                    {pair.hotelLabel}
                  </span>
                </span>
              )}
            </div>
            <div className={styles.pairHeroFooter}>
              {purchaseLines.length > 0 && <div className={styles.purchaseLines}>{purchaseLines}</div>}
              <div className={styles.markActions}>
                {PURCHASE_KINDS.filter(tracksSide).map((kind) => (
                  <Button
                    key={kind}
                    type="button"
                    variant="outline"
                    size="sm"
                    data-testid={`mark-bought-${kind}`}
                    onClick={() => openMarkBought(kind)}
                  >
                    {PURCHASE_COPY[kind].button}
                  </Button>
                ))}
              </div>
            </div>
          </section>
        )}

        <MarkBoughtDialog
          request={markRequest}
          isSubmitting={isMarking}
          onCancel={() => setMarkRequest(null)}
          onSubmit={handleMarkBought}
        />

        {!allBooked && <PairVerdictStrip verdict={pairVerdict} insights={routeInsights} {...pair} />}

        {/* Main Content Grid — chart left, offers right */}
        {!allBooked && (
          <div className={styles.offersGrid}>
            {/* Chart */}
            <Card className={styles.chartCard}>
              <CardContent className={styles.chartCardContent}>
                <div className={styles.chartHeader}>
                  <span className={styles.chartTitle}>Price History</span>
                  {chartViews.length > 1 && (
                    <ChartViewSwitch
                      views={chartViews}
                      value={chartView}
                      onChange={setRequestedChartView}
                    />
                  )}
                  <div className={styles.chartLegendCompact}>
                    {chartView === "total" && (
                      <span>
                        <span
                          className={`${styles.legendLine} ${styles.legendLineThick}`}
                          style={{ borderTopColor: "var(--chart-1)" }}
                        />{" "}
                        Total
                      </span>
                    )}
                    {chartView !== "hotel" && (
                      <span>
                        <span
                          className={`${styles.legendLine} ${styles.legendLineDashed}`}
                          style={{ borderTopColor: "var(--chart-2)" }}
                        />{" "}
                        Flight (min)
                      </span>
                    )}
                    {chartView === "flight" && routePoints.length > 0 && (
                      <span>
                        <span
                          className={styles.legendLine}
                          style={{
                            borderTopColor: "var(--chart-2)",
                            borderTopStyle: "dotted",
                          }}
                        />{" "}
                        Route history (Google)
                      </span>
                    )}
                    {chartView === "flight" && routeTypicalBand && (
                      <span>
                        <span
                          className={styles.legendDot}
                          style={{ background: "color-mix(in srgb, var(--chart-2) 25%, transparent)" }}
                        />{" "}
                        Route typical range
                      </span>
                    )}
                    {chartView !== "hotel" && selectedFlightKey && (
                      <span>
                        <span
                          className={styles.legendLine}
                          style={{ borderTopColor: "var(--chart-2)" }}
                        />{" "}
                        {selectedFlightLabel ?? "Selected Flight"}
                      </span>
                    )}
                    {chartView !== "flight" && (
                      <span>
                        <span
                          className={`${styles.legendLine} ${styles.legendLineDashed}`}
                          style={{ borderTopColor: "var(--chart-3)" }}
                        />{" "}
                        Hotel (min)
                      </span>
                    )}
                    {chartView !== "flight" && selectedHotelKey && (
                      <span>
                        <span
                          className={styles.legendLine}
                          style={{ borderTopColor: "var(--chart-3)" }}
                        />{" "}
                        {selectedHotelLabel ?? "Selected Hotel"}
                      </span>
                    )}
                  </div>
                </div>
                <PriceHistoryChart
                  chartData={trackedChartData}
                  view={chartView}
                  routePoints={routePoints}
                  band={routeTypicalBand}
                  selectedHotelKey={selectedHotelKey}
                  selectedHotelLabel={selectedHotelLabel}
                  selectedFlightKey={selectedFlightKey}
                  selectedFlightLabel={selectedFlightLabel}
                  nowValue={
                    chartView === "flight"
                      ? effectiveFlightPrice
                      : chartView === "hotel"
                        ? effectiveHotelPrice
                        : effectiveTotalPrice
                  }
                  purchases={purchases}
                />
              </CardContent>
            </Card>

            {/* Offers panel — tabs when tracking both, a plain list of the one side tracked */}
            <Card className={styles.listCard}>
              <CardContent className={styles.listCardContent}>
                {trackFlights && trackHotels && (
                  <>
                    <div className={styles.offersTabs}>
                      <button
                        type="button"
                        className={`${styles.offersTab} ${offersTab === "flights" ? styles.offersTabActive : ""}`}
                        onClick={() => setOffersTab("flights")}
                      >
                        <Plane className="h-4 w-4" />
                        Flights
                      </button>
                      <button
                        type="button"
                        className={`${styles.offersTab} ${offersTab === "hotels" ? styles.offersTabActive : ""}`}
                        onClick={() => setOffersTab("hotels")}
                      >
                        <Hotel className="h-4 w-4" />
                        Hotels
                      </button>
                    </div>
                    {offersTab === "flights" ? (
                      <FlightsList
                        flights={latestOffers.flights}
                        selectedFlightKey={selectedFlightKey}
                        expandedFlightKey={selection.expandedFlightId}
                        onSelectFlight={(id) => dispatchSelection({ type: "selectFlight", id })}
                        isRemoving={isRemovingOffer}
                        onRemove={handleRemoveOffer}
                        isFetching={isRefreshing}
                      />
                    ) : (
                      <HotelsList
                        hotels={latestOffers.hotels}
                        selectedHotelKey={selectedHotelKey}
                        expandedHotelKey={selection.expandedHotelId}
                        onSelectHotel={(id) => dispatchSelection({ type: "selectHotel", id })}
                        isRemoving={isRemovingOffer}
                        onRemove={handleRemoveOffer}
                        nights={nights}
                        isFetching={isRefreshing}
                      />
                    )}
                  </>
                )}
                {trackHotels && !trackFlights && (
                  <>
                    <div className={styles.listHeader}>
                      <Hotel className="h-4 w-4" />
                      <span>Hotels</span>
                    </div>
                    <HotelsList
                      hotels={latestOffers.hotels}
                      selectedHotelKey={selectedHotelKey}
                      expandedHotelKey={selection.expandedHotelId}
                      onSelectHotel={(id) => dispatchSelection({ type: "selectHotel", id })}
                      isRemoving={isRemovingOffer}
                      onRemove={handleRemoveOffer}
                      nights={nights}
                      isFetching={isRefreshing}
                    />
                  </>
                )}
                {trackFlights && !trackHotels && (
                  <>
                    <div className={styles.listHeader}>
                      <Plane className="h-4 w-4" />
                      <span>Flights</span>
                    </div>
                    <FlightsList
                      flights={latestOffers.flights}
                      selectedFlightKey={selectedFlightKey}
                      expandedFlightKey={selection.expandedFlightId}
                      onSelectFlight={(id) => dispatchSelection({ type: "selectFlight", id })}
                      isRemoving={isRemovingOffer}
                      onRemove={handleRemoveOffer}
                      isFetching={isRefreshing}
                    />
                  </>
                )}
              </CardContent>
            </Card>
          </div>
        )}
      </div>
    </>
  );
}
