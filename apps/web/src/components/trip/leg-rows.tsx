"use client";

import React, { useState } from "react";
import { ArrowRight, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { AirlineChip } from "@/components/aurora/airline-chip";
import { formatDuration, formatFlightTime, formatPrice, formatShortDate, getAirlineName } from "@/lib/format";
import {
  arrivalDays,
  carrierNames,
  fareText,
  listNote,
  groupingAction,
  itinerarySteps,
  layoverText,
  otherDay,
  legRowState,
  optionCarriers,
  boardLoadText,
  compareText,
  ONE_WAY_LOADING_TEXT,
  optionGroups,
  pricingListText,
  separateFare,
  priceOnRow,
  providerTag,
  rowSummary,
  shownOption,
  ticketHeading,
  ticketPriceShown,
  TRACK_TWO_TICKETS_TEXT,
  twoTicketNote,
  type FlightSegment,
  type LegOption,
  type LegRowState,
  type TripLegDetail,
  type TripTicketOut,
} from "@/lib/leg-board";

export interface LegRowsTrip {
  legs?: TripLegDetail[];
  tickets?: TripTicketOut[];
  purchases?: { kind: string }[];
}

export interface LegRowsProps {
  trip: LegRowsTrip;
  /** The leg whose pick or grouping is being saved: every option is locked until it is. */
  busyLegId: string | null;
  onPick: (legId: string, key: string | null) => void;
  onGrouping: (legId: string, separate: boolean) => void;
  onRetry: () => void;
  /** Multi-city boards loading on request, by leg id: still searching, or given up. */
  boardLoads?: Readonly<Record<string, "loading" | "failed">>;
  /** A row was opened (the page loads a multi-city leg's board then). */
  onOpen?: (legId: string) => void;
  /** Ask again for a board that did not load. */
  onRetryBoard?: (legId: string) => void;
  /** Tickets whose legs' one-way fares are being listed, by ticket id. */
  oneWayLoading?: Readonly<Record<string, boolean>>;
}

const WEEKDAY = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" });

function weekday(isoDate: string): string {
  return WEEKDAY.format(new Date(`${isoDate}T00:00:00Z`));
}

function stopsText(stops: number, airports: string[] = []): string {
  if (stops <= 0) return "nonstop";
  const where = airports.length > 0 ? ` in ${airports.join(", ")}` : "";
  return `${stops} stop${stops === 1 ? "" : "s"}${where}`;
}

/** The arrival time, with "+1" when it lands on another day. */
function arrivalText(departure: string, arrival: string): string {
  return [formatFlightTime(arrival), arrivalDays(departure, arrival)].filter(Boolean).join(" ");
}

function timesText(option: Pick<LegOption, "departure_time" | "arrival_time">): string | null {
  if (!option.departure_time || !option.arrival_time) return null;
  return `${formatFlightTime(option.departure_time)} to ${arrivalText(option.departure_time, option.arrival_time)}`;
}

/**
 * The shown flight's times and stops, after its name on the row's one line.
 * Each piece stays whole: the line wraps between pieces, never inside a time.
 */
/**
 * The row's logos come from the flight it describes. A stale return's summary
 * names the outbound it is updating for, and a bought row with no pick names no
 * flight, so neither shows a flight's logos or details.
 */
function showsFlight(leg: TripLegDetail, state: LegRowState): boolean {
  if (state === "bought") return Boolean(leg.picked_key);
  return !["pending", "no_price", "no_fare", "failed", "pick_not_listed", "not_on_one_ticket", "paused", "stale_return"].includes(
    state,
  );
}

function detailParts(leg: TripLegDetail, state: LegRowState): string[] {
  if (!showsFlight(leg, state) || state === "bought") return [];
  const shown = shownOption(leg);
  if (!shown) return [];
  return [timesText(shown), stopsText(shown.stops, shown.stop_airports ?? [])].filter((part): part is string => Boolean(part));
}

/**
 * The carriers' logos: one tile, or two overlapped for a mixed itinerary.
 * ``size`` is the single tile; a pair uses smaller tiles in about the same width.
 */
function Carriers({
  codes,
  size = 40,
  className,
  keepPlace,
}: Readonly<{ codes: string[]; size?: number; className?: string; keepPlace?: boolean }>) {
  // In a grid column the empty cell keeps its place; inline it takes no room.
  if (codes.length === 0) return keepPlace ? <span aria-hidden="true" className={className} /> : null;
  return (
    <span aria-hidden="true" className={cn("flex", className)}>
      <AirlineChip
        carrierCode={codes[0]}
        secondaryCode={codes[1] ?? null}
        size={codes.length > 1 ? Math.round(size * 0.8) : size === 40 ? undefined : size}
      />
    </span>
  );
}

/** A price, or "Pricing" in its place while the ticket is being priced. */
function PriceText({
  shown,
  price,
  className,
}: Readonly<{ shown: "price" | "pricing" | null; price: string | null | undefined; className?: string }>) {
  if (shown === "pricing") return <span className={cn("font-bold text-[var(--wf-muted)]", className)}>Pricing</span>;
  if (shown !== "price" || price == null) return null;
  return <span className={cn("font-extrabold", className)}>{formatPrice(price)}</span>;
}

function LinkButton({
  children,
  onClick,
  disabled,
  testId,
}: Readonly<{ children: string; onClick: () => void; disabled?: boolean; testId?: string }>) {
  return (
    <button
      type="button"
      data-testid={testId}
      disabled={disabled}
      onClick={onClick}
      className="whitespace-nowrap text-left text-sm font-bold text-[var(--wf-ink)] underline underline-offset-[3px] disabled:opacity-45 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--wf-blue)]"
    >
      {children}
    </button>
  );
}

/** One end of a flight: "MUC 4:45 PM Sat", from what is known of it. */
function segmentEnd(airport: string | null | undefined, time: string | null | undefined, legDate: string): string {
  return [airport, time ? formatFlightTime(time) : null, otherDay(time, legDate)].filter(Boolean).join(" ");
}

/** "SFO 4:35 PM → LHR 11:00 AM Sat", leaving out whatever the source did not list. */
function SegmentRoute({ segment, legDate }: Readonly<{ segment: FlightSegment; legDate: string }>) {
  const from = segmentEnd(segment.departure_airport, segment.departure_time, legDate);
  const to = segmentEnd(segment.arrival_airport, segment.arrival_time, legDate);
  if (from && to) {
    return (
      <span>
        <span className="whitespace-nowrap">{from}</span>
        <span aria-hidden="true"> → </span>
        <span className="sr-only"> to </span>
        <span className="whitespace-nowrap">{to}</span>
      </span>
    );
  }
  if (!from && !to) return <span />;
  return <span className="whitespace-nowrap">{from ? `From ${from}` : `To ${to}`}</span>;
}

/**
 * An option's flights, one quiet line each, with the layover between them. The flight
 * numbers line up in one column and the layover sits under the route.
 */
function OptionFlights({ option, legDate, id }: Readonly<{ option: LegOption; legDate: string; id: string }>) {
  return (
    <ol
      id={id}
      data-testid={id}
      className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 pb-3 pl-8 text-sm @md:pl-[98px]"
    >
      {itinerarySteps(option).map((step, i) =>
        step.kind === "layover" ? (
          <li key={`layover-${i}`} className="col-start-2 text-[var(--wf-muted)]">
            {layoverText(step)}
          </li>
        ) : (
          <li key={`flight-${i}`} className="col-span-2 grid grid-cols-subgrid">
            <span className="font-bold">{step.segment.flight_number ?? step.segment.carrier_code}</span>
            <SegmentRoute segment={step.segment} legDate={legDate} />
          </li>
        ),
      )}
    </ol>
  );
}

/** One row per flight; opening a row shows its options to pick from, each with its flights on request. */
export function LegRows({
  trip,
  busyLegId,
  onPick,
  onGrouping,
  onRetry,
  boardLoads = {},
  onOpen,
  onRetryBoard,
  oneWayLoading = {},
}: Readonly<LegRowsProps>) {
  const [openLegId, setOpenLegId] = useState<string | null>(null);
  // The one option showing its flights, as "<leg id>:<option key>". Options start collapsed.
  const [flightsOf, setFlightsOf] = useState<string | null>(null);
  const legs = trip.legs ?? [];
  const tickets = trip.tickets ?? [];
  const flightsBought = (trip.purchases ?? []).some((p) => p.kind === "flight");
  const stateOf = (leg: TripLegDetail) =>
    legRowState(
      leg,
      tickets.find((t) => t.id === leg.ticket_id),
      flightsBought,
      { loadingBoard: boardLoads[leg.id] === "loading" },
    );
  // A ticket for several flights is one price: it is shown once, over the rows.
  // The heading stays without a price, so the legs still read as booked together.
  const shared = flightsBought
    ? []
    : tickets
        .filter((ticket) => !priceOnRow(ticket))
        .map((ticket) => {
          const ticketLegs = legs.filter((leg) => leg.ticket_id === ticket.id);
          return { ticket, shown: ticketPriceShown(ticket, ticketLegs.map(stateOf)) };
        });

  return (
    <div className="@container grid gap-2.5" data-testid="leg-rows">
      {shared.map(({ ticket, shown }) => {
        const tag = shown === "price" ? providerTag(ticket) : null;
        const two = twoTicketNote(ticket, formatPrice, getAirlineName);
        const fare = fareText(ticket, formatPrice);
        return (
          <div
            key={ticket.id}
            data-testid={`ticket-price-${ticket.position}`}
            className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 px-0.5"
          >
            <span className="text-sm text-[var(--wf-muted)]">{ticketHeading(ticket, legs)}</span>
            <PriceText shown={shown} price={ticket.price} className="text-right text-lg" />
            {fare && (
              <span
                data-testid={`ticket-fare-${ticket.position}`}
                className={cn("text-[13px] text-[var(--wf-muted)]", ticket.status === "no_fare" ? "col-span-2" : "col-start-1")}
              >
                {fare}
              </span>
            )}
            {tag && <span className="col-start-2 text-right text-[13px] text-[var(--wf-muted)]">{tag}</span>}
            {two && (
              <div
                data-testid={`two-tickets-${ticket.position}`}
                className="col-span-2 mt-2 mb-1 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 rounded-[var(--wf-radius-panel)] border-2 border-[var(--wf-line)] bg-[var(--wf-surface)] px-4 py-3"
              >
                <span className="min-w-0">
                  <span className="block font-extrabold">{two.headline}</span>
                  <span className="block text-sm text-[var(--wf-muted)]">{two.detail}</span>
                </span>
                <LinkButton
                  testId={`track-two-tickets-${ticket.position}`}
                  disabled={busyLegId !== null}
                  onClick={() => onGrouping(two.legId, true)}
                >
                  {TRACK_TWO_TICKETS_TEXT}
                </LinkButton>
              </div>
            )}
          </div>
        );
      })}
      {legs.map((leg) => {
        const ticket = tickets.find((t) => t.id === leg.ticket_id);
        const boardLoad = boardLoads[leg.id];
        const state = stateOf(leg);
        const ticketLegs = ticket?.leg_ids ?? [];
        const outbound = ticketLegs.length === 2 && ticketLegs[1] === leg.id ? legs.find((l) => l.id === ticketLegs[0]) : undefined;
        const carriers = showsFlight(leg, state) ? optionCarriers(shownOption(leg)) : [];
        const summary = rowSummary(leg, state, outbound?.picked_label, carrierNames(carriers, getAirlineName));
        const detail = detailParts(leg, state);
        const rowPriceShown = !flightsBought && priceOnRow(ticket) ? ticketPriceShown(ticket, [state]) : null;
        const fare = !flightsBought && priceOnRow(ticket) ? fareText(ticket, formatPrice) : null;
        const note = listNote(ticket);
        const canOpen = state !== "bought";
        const open = canOpen && openLegId === leg.id;
        const options = leg.board?.options ?? [];
        const groups = ticket ? optionGroups(ticket, leg, leg.board ?? null) : [{ label: "", priceLabel: "", separate: false, options }];
        // The one-way search has listed this leg's flights; only the one-ticket prices are still coming.
        const listed = groups.some((group) => group.separate);
        // This list was priced for another pick: it is the old one until the new prices land.
        const updating = pricingListText(leg, ticket, outbound?.picked_label);
        const findingSeparate = Boolean(ticket && oneWayLoading[ticket.id]) && !leg.board?.one_way_listed;
        // One save at a time: two answers could land out of order.
        const busy = busyLegId !== null;
        const grouping = groupingAction(ticket);

        return (
          <div
            key={leg.id}
            className={cn(
              "overflow-hidden rounded-[var(--wf-radius-panel)] border-2",
              open ? "border-[var(--wf-ink)]" : "border-[var(--wf-line)]",
            )}
          >
            <button
              type="button"
              data-testid={`leg-row-${leg.position}`}
              aria-expanded={open}
              onClick={() => {
                if (!canOpen) return;
                setOpenLegId(open ? null : leg.id);
                if (!open) onOpen?.(leg.id);
              }}
              className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 bg-[var(--wf-surface)] p-3 text-left @md:grid-cols-[52px_58px_minmax(0,1fr)_auto] @2xl:grid-cols-[52px_74px_150px_minmax(0,1fr)_auto] @2xl:gap-x-4 @2xl:px-4 @2xl:py-3.5 focus-visible:outline-3 focus-visible:-outline-offset-3 focus-visible:outline-[color:var(--wf-blue)]"
            >
              <Carriers codes={carriers} keepPlace className="hidden @md:col-start-1 @md:row-start-1 @md:flex" />
              {/* A narrow panel puts the date, with small logos, on its own line, so the flight line gets the row's width. */}
              <span className="col-start-1 row-start-1 flex items-center gap-2 whitespace-nowrap text-[13px] @md:col-start-2 @md:block @md:text-base">
                <Carriers codes={carriers} size={20} className="@md:hidden" />
                <span>
                  <span className="font-semibold text-[var(--wf-muted)] @md:block @md:text-[13px]">
                    {weekday(leg.depart_date)}
                    <span className="@md:hidden">,</span>
                  </span>{" "}
                  <span className="font-extrabold">{formatShortDate(leg.depart_date)}</span>
                </span>
              </span>
              <span className="col-start-1 row-start-2 min-w-0 @md:col-start-3 @md:row-start-1 @2xl:contents">
                <span className="flex items-center gap-2 text-[22px] font-black leading-tight tracking-[-0.01em] @2xl:text-2xl">
                  {leg.origin}
                  <ArrowRight className="h-4 w-4" strokeWidth={3} aria-hidden="true" />
                  <span className="sr-only"> to </span>
                  {leg.destination}
                </span>
                <span className="mt-0.5 block text-sm text-[var(--wf-muted)] @2xl:mt-0" data-testid={`leg-flight-${leg.position}`}>
                  <span className="font-semibold text-[var(--wf-ink)]">{summary}</span>
                  {detail.map((part, i) => (
                    <React.Fragment key={i}>
                      {", "}
                      <span className="whitespace-nowrap">{part}</span>
                    </React.Fragment>
                  ))}
                  {fare && (
                    <span className="block text-[13px]" data-testid={`leg-fare-${leg.position}`}>
                      {fare}
                    </span>
                  )}
                </span>
              </span>
              <span className="col-start-2 row-span-2 row-start-1 flex items-center gap-3 @md:col-start-4 @md:row-span-1 @2xl:col-start-5">
                <PriceText shown={rowPriceShown} price={ticket?.price} />
                <ChevronDown
                  aria-hidden="true"
                  className={cn(
                    "h-5 w-5",
                    open ? "rotate-180 text-[var(--wf-ink)]" : "text-[var(--wf-muted)]",
                    !canOpen && "invisible",
                  )}
                />
              </span>
            </button>
            {(state === "failed" || state === "pending") && ticketLegs[0] === leg.id && (
              <div className="flex justify-end border-t-2 border-[var(--wf-line)] bg-[var(--wf-surface)] px-4 py-2">
                <LinkButton onClick={onRetry}>{state === "pending" ? "Check now" : "Try again"}</LinkButton>
              </div>
            )}
            {state === "not_on_one_ticket" && grouping === "split" && !ticket?.two_tickets && (
              <div className="flex justify-end border-t-2 border-[var(--wf-line)] bg-[var(--wf-surface)] px-4 py-2">
                <LinkButton
                  testId={`leg-book-alone-${leg.position}`}
                  disabled={busy}
                  onClick={() => onGrouping(leg.id, true)}
                >
                  Book it separately
                </LinkButton>
              </div>
            )}
            {open && (
              <div className="border-t-2 border-[var(--wf-line)] bg-[var(--wf-surface)] px-4 pt-1.5 pb-3.5">
                <div
                  role="radiogroup"
                  aria-label={`Flights from ${leg.origin} to ${leg.destination} on ${formatShortDate(leg.depart_date)}`}
                >
                  {boardLoad === "loading" && (
                    <p role="status" className="pt-3 pb-1 text-sm font-bold">
                      {boardLoadText("loading", listed)}
                    </p>
                  )}
                  {!boardLoad && (updating || findingSeparate) && (
                    <p role="status" className="pt-3 pb-1 text-sm font-bold">
                      {updating ?? ONE_WAY_LOADING_TEXT}
                    </p>
                  )}
                  {boardLoad === "failed" && (
                    <p className="pt-3 pb-1 text-sm" data-testid={`leg-board-failed-${leg.position}`}>
                      {boardLoadText("failed", listed)}{" "}
                      <LinkButton onClick={() => onRetryBoard?.(leg.id)}>Try again</LinkButton>
                    </p>
                  )}
                  {note && options.length > 0 && <p className="pt-3 text-sm text-[var(--wf-muted)]">{note}</p>}
                  {groups.map((group) => (
                    <div
                      key={group.label}
                      role="group"
                      aria-label={group.label}
                      aria-busy={updating ? true : undefined}
                      className={cn(updating && "opacity-60")}
                    >
                      <div className="flex justify-between gap-x-4 pt-2 pb-0.5 text-[13px] font-semibold text-[var(--wf-muted)]">
                        <span>{group.label}</span>
                        {ticket && <span className="text-right">{group.priceLabel}</span>}
                      </div>
                      {group.options.length === 0 && !boardLoad && (
                        <p className="py-3 text-sm text-[var(--wf-muted)]">Checking prices</p>
                      )}
                      {group.options.map((option, groupIndex) => {
                        const index = options.indexOf(option);
                        const picked = option.key === leg.picked_key;
                        const codes = optionCarriers(option);
                        const airline = carrierNames(codes, getAirlineName);
                        const meta = [
                          option.label,
                          stopsText(option.stops, option.stop_airports ?? []),
                          option.duration_minutes ? formatDuration(option.duration_minutes) : null,
                        ].filter((part): part is string => Boolean(part));
                        const flightsKey = `${leg.id}:${option.key}`;
                        // A nonstop's one flight is already the option itself, so only connections open.
                        const hasFlights = (option.segments ?? []).length > 1;
                        const showFlights = hasFlights && flightsOf === flightsKey;
                        const flightsId = `leg-option-flights-${leg.position}-${index}`;
                        const pick = () => {
                          if (!busy && !picked) onPick(leg.id, option.key);
                        };
                        const separately = group.separate;
                        const two = separately && ticket ? separateFare(option, ticket) : null;
                        return (
                          <div key={option.key} className={cn(groupIndex > 0 && "border-t-2 border-[var(--wf-line)]")}>
                          <div className="flex items-center gap-2.5 @md:gap-3">
                          <button
                            type="button"
                            role="radio"
                            aria-checked={picked}
                            aria-disabled={busy || undefined}
                            data-testid={`leg-option-${leg.position}-${index}`}
                            onClick={pick}
                            className="grid min-w-0 flex-1 grid-cols-[22px_44px_minmax(0,1fr)] items-center gap-2.5 py-3 @md:grid-cols-[22px_52px_minmax(0,1fr)] @md:gap-3 text-left focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--wf-blue)]"
                          >
                            <span
                              aria-hidden="true"
                              className={cn(
                                "grid h-[22px] w-[22px] place-items-center rounded-full border-2",
                                picked ? "border-[var(--wf-ink)]" : "border-[var(--wf-muted)]",
                              )}
                            >
                              {picked && <span className="h-2.5 w-2.5 rounded-full bg-[var(--wf-ink)]" />}
                            </span>
                            <Carriers codes={codes} size={32} keepPlace className="@md:hidden" />
                            <Carriers codes={codes} keepPlace className="hidden @md:flex" />
                            <span className="min-w-0">
                              <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                <span className="font-extrabold">
                                  {option.departure_time && option.arrival_time ? (
                                    <>
                                      <span className="whitespace-nowrap">{formatFlightTime(option.departure_time)}</span> to{" "}
                                      <span className="whitespace-nowrap">
                                        {arrivalText(option.departure_time, option.arrival_time)}
                                      </span>
                                    </>
                                  ) : (
                                    option.label
                                  )}
                                </span>
                                {picked && (
                                  <span className="rounded-[var(--wf-radius-tag)] bg-[var(--wf-sign)] px-1.5 pt-0.5 pb-px text-xs font-extrabold text-[var(--wf-sign-ink)]">
                                    Your pick
                                  </span>
                                )}
                              </span>
                              <span className="block text-sm text-[var(--wf-muted)]">
                                {airline && <span className="font-semibold text-[var(--wf-ink)]">{airline} </span>}
                                {meta.map((part, i) => (
                                  <React.Fragment key={i}>
                                    {i > 0 && ", "}
                                    <span className="whitespace-nowrap">{part}</span>
                                  </React.Fragment>
                                ))}
                              </span>
                              {two && (
                                <span className="block text-[13px] text-[var(--wf-muted)]" data-testid={`leg-option-two-tickets-${leg.position}-${index}`}>
                                  {formatPrice(option.price)} plus {formatPrice(two.otherFare)} for your other flight
                                  {two.difference != null &&
                                    `. ${compareText(two.difference, formatPrice(Math.abs(two.difference)))}`}
                                </span>
                              )}
                            </span>
                            <span className="sr-only">
                              , {formatPrice(two ? two.total : option.price)}
                              {separately && (two ? " for both flights on two tickets" : " one way, sold separately")}
                            </span>
                          </button>
                          <span className={cn("flex flex-col items-end", busy || picked ? "" : "cursor-pointer")}>
                            {/* The radio says the price to assistive tech; this copy is a wider pointer target. */}
                            <span aria-hidden="true" className="text-lg font-extrabold" onClick={pick}>
                              {formatPrice(two ? two.total : option.price)}
                            </span>
                            {hasFlights && (
                              <button
                                type="button"
                                data-testid={`leg-option-flights-toggle-${leg.position}-${index}`}
                                aria-label={`${showFlights ? "Hide" : "Show"} flights of ${option.label}`}
                                aria-expanded={showFlights}
                                aria-controls={showFlights ? flightsId : undefined}
                                onClick={() => setFlightsOf(showFlights ? null : flightsKey)}
                                className="-mr-1 grid h-7 w-7 place-items-center rounded-full text-[var(--wf-muted)] hover:text-[var(--wf-ink)] focus-visible:outline-3 focus-visible:outline-offset-1 focus-visible:outline-[color:var(--wf-blue)]"
                              >
                                <ChevronDown aria-hidden="true" className={cn("h-5 w-5", showFlights && "rotate-180")} />
                              </button>
                            )}
                          </span>
                          </div>
                          {showFlights && <OptionFlights option={option} legDate={leg.depart_date} id={flightsId} />}
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
                {(leg.picked_key || grouping) && (
                  <div className="flex flex-wrap justify-between gap-x-4 gap-y-2 border-t-2 border-[var(--wf-line)] pt-2.5">
                    {leg.picked_key ? (
                      <LinkButton
                        testId={`leg-track-cheapest-${leg.position}`}
                        disabled={busy}
                        onClick={() => onPick(leg.id, null)}
                      >
                        Track the cheapest
                      </LinkButton>
                    ) : (
                      <span />
                    )}
                    {grouping && (
                      <LinkButton
                        testId={`leg-book-separately-${leg.position}`}
                        disabled={busy}
                        onClick={() => onGrouping(leg.id, grouping === "split")}
                      >
                        {grouping === "join" ? "Book with the other flights" : "Book this flight separately"}
                      </LinkButton>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
