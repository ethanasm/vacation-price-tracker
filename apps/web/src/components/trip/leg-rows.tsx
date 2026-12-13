"use client";

import { useState } from "react";
import { ArrowRight, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatDuration, formatFlightTime, formatPrice, formatShortDate } from "@/lib/format";
import {
  groupingAction,
  legRowState,
  priceColumnLabel,
  providerTag,
  rowSummary,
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
  /** The leg whose pick or grouping is being saved: its options are locked. */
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

function timesText(option: Pick<LegOption, "departure_time" | "arrival_time">): string | null {
  if (!option.departure_time || !option.arrival_time) return null;
  return `${formatFlightTime(option.departure_time)} to ${formatFlightTime(option.arrival_time)}`;
}

/** The row's second line: the shown flight's times and stops. */
function detailText(leg: TripLegDetail, state: LegRowState): string | null {
  if (state === "pending" || state === "no_price" || state === "failed" || state === "pick_not_listed") return null;
  const options = leg.board?.options ?? [];
  const shown = leg.picked_key ? options.find((o) => o.key === leg.picked_key) : options[0];
  if (!shown) return null;
  return [timesText(shown), stopsText(shown.stops, shown.stop_airports ?? [])].filter(Boolean).join(", ");
}

/** The row's price: the leg's ticket price, or a status word where it goes. */
function rowPrice(ticket: TripTicketOut | undefined, state: LegRowState): string | null {
  if (state === "pricing") return "Pricing";
  if (state !== "picked" && state !== "cheapest" && state !== "stale_return" && state !== "loading_board") return null;
  return ticket?.price != null ? formatPrice(ticket.price) : null;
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

/** One row per flight; opening a row shows its options to pick from. */
export function LegRows({
  trip,
  busyLegId,
  onPick,
  onGrouping,
  onRetry,
  boardLoads = {},
  onOpen,
  onRetryBoard,
}: Readonly<LegRowsProps>) {
  const [openLegId, setOpenLegId] = useState<string | null>(null);
  const legs = trip.legs ?? [];
  const tickets = trip.tickets ?? [];
  const flightsBought = (trip.purchases ?? []).some((p) => p.kind === "flight");

  return (
    <div className="grid gap-2.5" data-testid="leg-rows">
      {legs.map((leg) => {
        const ticket = tickets.find((t) => t.id === leg.ticket_id);
        const boardLoad = boardLoads[leg.id];
        const state = legRowState(leg, ticket, flightsBought, { loadingBoard: boardLoad === "loading" });
        const ticketLegs = ticket?.leg_ids ?? [];
        const outbound = ticketLegs.length === 2 && ticketLegs[1] === leg.id ? legs.find((l) => l.id === ticketLegs[0]) : undefined;
        const summary = rowSummary(leg, state, outbound?.picked_label);
        const detail = detailText(leg, state);
        const price = rowPrice(ticket, state);
        const tag = ticket && state !== "bought" ? providerTag(ticket) : null;
        const canOpen = state !== "bought";
        const open = canOpen && openLegId === leg.id;
        const options = leg.board?.options ?? [];
        const busy = busyLegId === leg.id;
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
              className="grid w-full grid-cols-[58px_minmax(0,1fr)_20px] items-center gap-x-3 gap-y-1 bg-[var(--wf-surface)] p-3 text-left sm:grid-cols-[74px_minmax(0,150px)_minmax(0,1fr)_24px] sm:gap-4 sm:px-4 sm:py-3.5 focus-visible:outline-3 focus-visible:-outline-offset-3 focus-visible:outline-[color:var(--wf-blue)]"
            >
              <span>
                <span className="text-[13px] font-semibold text-[var(--wf-muted)]">{weekday(leg.depart_date)}</span>
                <br />
                <span className="font-extrabold">{formatShortDate(leg.depart_date)}</span>
              </span>
              <span className="flex items-center gap-2 text-[22px] font-black tracking-[-0.01em] sm:text-2xl">
                {leg.origin}
                <ArrowRight className="h-4 w-4" strokeWidth={3} aria-hidden="true" />
                <span className="sr-only"> to </span>
                {leg.destination}
              </span>
              <span className="col-start-2 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 sm:col-start-auto">
                <span className="font-extrabold">{summary}</span>
                {price && <span className="text-right font-extrabold">{price}</span>}
                {detail && <span className="text-sm text-[var(--wf-muted)]">{detail}</span>}
                {tag && <span className="col-start-2 text-right text-[13px] text-[var(--wf-muted)]">{tag}</span>}
              </span>
              <ChevronDown
                aria-hidden="true"
                className={cn(
                  "col-start-3 row-start-1 h-5 w-5 sm:col-start-auto sm:row-start-auto",
                  open ? "rotate-180 text-[var(--wf-ink)]" : "text-[var(--wf-muted)]",
                  !canOpen && "invisible",
                )}
              />
            </button>
            {(state === "failed" || state === "pending") && ticketLegs[0] === leg.id && (
              <div className="flex justify-end border-t-2 border-[var(--wf-line)] bg-[var(--wf-surface)] px-4 py-2">
                <LinkButton onClick={onRetry}>Try again</LinkButton>
              </div>
            )}
            {open && (
              <div className="border-t-2 border-[var(--wf-line)] bg-[var(--wf-surface)] px-4 pt-1.5 pb-3.5">
                <div
                  role="radiogroup"
                  aria-label={`Flights from ${leg.origin} to ${leg.destination} on ${formatShortDate(leg.depart_date)}`}
                >
                  <div className="flex justify-between pt-2 pb-0.5 text-[13px] font-semibold text-[var(--wf-muted)]">
                    <span>
                      {options.length} {options.length === 1 ? "flight" : "flights"}
                    </span>
                    {ticket && <span>{priceColumnLabel(ticket, leg, leg.board ?? null)}</span>}
                  </div>
                  {boardLoad === "loading" && (
                    <p role="status" className="py-3 text-sm font-bold">
                      Finding flights. This takes up to a minute
                    </p>
                  )}
                  {boardLoad === "failed" && (
                    <p className="py-3 text-sm" data-testid={`leg-board-failed-${leg.position}`}>
                      Couldn't load flights.{" "}
                      <LinkButton onClick={() => onRetryBoard?.(leg.id)}>Try again</LinkButton>
                    </p>
                  )}
                  {options.length === 0 && !boardLoad && (
                    <p className="py-3 text-sm text-[var(--wf-muted)]">Checking prices</p>
                  )}
                  {options.map((option, index) => {
                    const picked = option.key === leg.picked_key;
                    const times = timesText(option);
                    const meta = [
                      option.label,
                      stopsText(option.stops, option.stop_airports ?? []),
                      option.duration_minutes ? formatDuration(option.duration_minutes) : null,
                    ]
                      .filter(Boolean)
                      .join(", ");
                    return (
                      <button
                        key={option.key}
                        type="button"
                        role="radio"
                        aria-checked={picked}
                        aria-disabled={busy || undefined}
                        data-testid={`leg-option-${leg.position}-${index}`}
                        onClick={() => {
                          if (!busy && !picked) onPick(leg.id, option.key);
                        }}
                        className={cn(
                          "grid w-full grid-cols-[22px_minmax(0,1fr)_auto] items-center gap-3.5 py-3 text-left aria-disabled:opacity-60 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--wf-blue)]",
                          index > 0 && "border-t-2 border-[var(--wf-line)]",
                        )}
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
                        <span className="min-w-0">
                          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span className="font-extrabold">{times ?? option.label}</span>
                            {picked && (
                              <span className="rounded-[var(--wf-radius-tag)] bg-[var(--wf-sign)] px-1.5 pt-0.5 pb-px text-xs font-extrabold text-[var(--wf-sign-ink)]">
                                Your pick
                              </span>
                            )}
                          </span>
                          <span className="block text-sm text-[var(--wf-muted)]">{meta}</span>
                        </span>
                        <span className="text-lg font-extrabold">{formatPrice(option.price)}</span>
                      </button>
                    );
                  })}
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
