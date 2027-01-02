"use client";

import {
  ArrowRight,
  Bed,
  ChevronDown,
  ChevronRight,
  Plane,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { ApiHotelOffer } from "@/lib/api";
import {
  formatDuration,
  formatPrice,
  formatShortDate,
  getAirlineName,
} from "@/lib/format";
import {
  carrierNames,
  groupingAction,
  optionCarriers,
  type TripLegDetail,
  type TripTicketOut,
} from "@/lib/leg-board";
import {
  breakfastLine,
  CANCELLATION_UNKNOWN,
  daySpan,
  hotelFacts,
  legView,
  type PriceMove,
  quote,
  stopsLine,
  ticketTitle,
} from "@/lib/trip-board";
import { OptionFlights } from "./option-flights";
import styles from "./trip-detail.module.css";

/** A side's or ticket's heading: what it is, its price, and how that moved. */
export function Group({
  title,
  icon,
  price,
  cents = false,
  paid,
  waiting = false,
  move = null,
  since = null,
  stay = false,
  children,
}: Readonly<{
  title: string;
  icon: ReactNode;
  price: number | string | null;
  /** Show the price to the cent: it nearly equals the alert. */
  cents?: boolean;
  /** What a bought side cost, to the cent, in place of a price. */
  paid?: string;
  waiting?: boolean;
  move?: PriceMove | null;
  since?: string | null;
  stay?: boolean;
  children: ReactNode;
}>) {
  return (
    <section
      className={`${styles.group} ${stay ? styles.stay : ""}`}
      aria-label={title}
    >
      <div className={styles.groupHead}>
        <h2>
          <span className={styles.mode} aria-hidden="true">
            {icon}
          </span>
          {title}
        </h2>
        <span className={styles.cost}>
          {waiting ? (
            <span className={styles.pill}>Checking</span>
          ) : (
            (paid ?? quote(price, cents))
          )}
          {move && !waiting && price !== null && (
            <span
              className={`${styles.pill} ${styles[move.direction]}`}
              title={since ? `Since ${since}` : undefined}
            >
              <span aria-hidden="true">{move.text}</span>
              <span className="sr-only">
                {move.spoken}
                {since && ` since ${since}`}
              </span>
            </span>
          )}
        </span>
      </div>
      {children}
    </section>
  );
}

/** One flight or stay: press it for its rules, or Compare for the others. */
function Row({
  id,
  title,
  name,
  children,
  compare,
  details,
}: Readonly<{
  id: string;
  title: ReactNode;
  /** The row in words, for the Compare button: "SFO to MUC, Sep 18". */
  name: string;
  children: ReactNode;
  compare: {
    label: string;
    count: number | null;
    waiting: boolean;
    onOpen: (opener: string) => void;
  } | null;
  details: ReactNode;
}>) {
  const [open, setOpen] = useState(false);
  const segment = useRef<HTMLDivElement>(null);
  // On a phone the details open under the tab bar: bring them into view.
  useEffect(() => {
    if (open) segment.current?.scrollIntoView?.({ block: "nearest" });
  }, [open]);
  const opener = `compare-${id}`;
  return (
    <div ref={segment} className={styles.segment}>
      <div className={styles.row}>
        <button
          type="button"
          className={styles.line}
          aria-expanded={open}
          aria-controls={`details-${id}`}
          data-testid={`row-${id}`}
          onClick={() => setOpen(!open)}
        >
          <span className={styles.route}>
            {title}
            <ChevronDown
              size={16}
              className={styles.chevron}
              aria-hidden="true"
            />
          </span>
          {children}
        </button>
        {compare && (
          <button
            type="button"
            id={opener}
            className={styles.compare}
            aria-disabled={compare.waiting || undefined}
            aria-haspopup="dialog"
            onClick={() => !compare.waiting && compare.onOpen(opener)}
          >
            <span>
              {compare.label}
              {compare.count !== null && ` ${compare.count}`}
            </span>
            <span className="sr-only">, {name}</span>
            {!compare.waiting && <ChevronRight size={15} aria-hidden="true" />}
          </button>
        )}
      </div>
      <div id={`details-${id}`} className={styles.reveal} hidden={!open}>
        {open && details}
      </div>
    </div>
  );
}

export interface FlightGroupsProps {
  legs: TripLegDetail[];
  tickets: TripTicketOut[];
  cents?: boolean;
  /** The flights' change since the last check. Only one ticket can carry it. */
  move: PriceMove | null;
  since: string | null;
  /** A pick is being saved: its ticket's price is still the last pick's. */
  busyLegId: string | null;
  /** Under the last flight. */
  after?: ReactNode;
  onCompare: (legId: string, opener: string) => void;
  onGrouping: (legId: string, separate: boolean) => void;
  onRetry: () => void;
}

export function FlightGroups(props: Readonly<FlightGroupsProps>) {
  const {
    legs,
    tickets,
    cents = false,
    move,
    since,
    busyLegId,
    after,
    onCompare,
    onGrouping,
    onRetry,
  } = props;
  return tickets.map((ticket, index) => {
    const own = legs.filter((leg) => leg.ticket_id === ticket.id);
    const waiting =
      own.some((leg) => leg.id === busyLegId) ||
      (ticket.status === "pricing" && ticket.price == null);
    const priced = ticket.status === "ok" || ticket.status === "pricing";
    return (
      <Group
        key={ticket.id}
        title={ticketTitle(ticket, index, tickets.length)}
        icon={<Plane />}
        price={priced ? (ticket.price ?? null) : null}
        cents={cents}
        waiting={waiting}
        move={tickets.length === 1 ? move : null}
        since={since}
      >
        {own.map((leg) => {
          const view = legView(leg, ticket, getAirlineName);
          const grouping = groupingAction(ticket);
          const option = view.option;
          const airline = option
            ? carrierNames(optionCarriers(option), getAirlineName)
            : null;
          return (
            <Row
              key={leg.id}
              id={leg.id}
              name={`${view.from} to ${view.to}, ${formatShortDate(leg.depart_date)}`}
              title={
                <>
                  {view.from}
                  <ArrowRight size={18} aria-hidden="true" />
                  <span className="sr-only"> to </span>
                  {view.to}
                  <span className={styles.legDate}>
                    {formatShortDate(leg.depart_date)}
                  </span>
                </>
              }
              compare={
                view.action
                  ? {
                      label: view.action,
                      count: view.actionCount,
                      waiting: busyLegId !== null,
                      onOpen: (opener) => onCompare(leg.id, opener),
                    }
                  : view.state === "stale_return"
                    ? {
                        label: "Updating",
                        count: null,
                        waiting: true,
                        onOpen: () => {},
                      }
                    : null
              }
              details={
                <>
                  {option && (
                    <>
                      <div className={styles.pair}>
                        <strong>{airline ?? view.facts}</strong>
                        {option.duration_minutes ? (
                          <b>{formatDuration(option.duration_minutes)}</b>
                        ) : null}
                      </div>
                      <p>
                        {stopsLine(option)}
                        {view.times?.later && option.arrival_time
                          ? ` · Arrives ${formatShortDate(option.arrival_time)}`
                          : ""}
                      </p>
                      {(option.segments ?? []).length > 1 && (
                        <OptionFlights
                          option={option}
                          legDate={leg.depart_date}
                        />
                      )}
                    </>
                  )}
                  {view.fare && (
                    <>
                      {option && <hr />}
                      <div className={styles.pair}>
                        <strong>
                          {own.length > 1
                            ? "One ticket for these flights"
                            : "One-way ticket"}
                        </strong>
                        {priced && !waiting && (
                          <b>{quote(ticket.price ?? null, cents)}</b>
                        )}
                      </div>
                      <p data-testid={`fare-${leg.id}`}>{view.fare}</p>
                    </>
                  )}
                  {!option && !view.fare && (
                    <p>
                      {view.waiting ??
                        "Compare the flights listed to choose another."}
                    </p>
                  )}
                  {view.state === "pending" && (
                    <button
                      type="button"
                      className={styles.quiet}
                      onClick={onRetry}
                    >
                      Check now
                    </button>
                  )}
                  {grouping && (
                    <button
                      type="button"
                      className={styles.quiet}
                      disabled={busyLegId !== null}
                      onClick={() => onGrouping(leg.id, grouping === "split")}
                    >
                      {grouping === "split"
                        ? "Book this flight separately"
                        : "Book with the other flights"}
                    </button>
                  )}
                </>
              }
            >
              {view.waiting && (
                <span className={styles.facts}>{view.waiting}</span>
              )}
              {view.problem && (
                <span className={styles.warn}>{view.problem}</span>
              )}
              {view.times && (
                <span className={styles.times}>
                  {view.times.departs}
                  <span className={styles.path} aria-hidden="true">
                    <Plane
                      size={15}
                      fill="currentColor"
                      style={{ transform: "rotate(45deg)" }}
                    />
                  </span>
                  <span className="sr-only"> to </span>
                  {view.times.arrives}
                  {view.times.later && (
                    <span className={styles.later}>{view.times.later}</span>
                  )}
                </span>
              )}
              {view.facts && <span className={styles.facts}>{view.facts}</span>}
              {view.airportChange && (
                <span className={styles.warn}>
                  Change airports · {view.airportChange}
                </span>
              )}
            </Row>
          );
        })}
        {index === tickets.length - 1 && after}
      </Group>
    );
  });
}

export interface HotelGroupProps {
  hotel: ApiHotelOffer | null;
  /** The saved pick's name, for when the last check didn't list it. */
  pickedName: string | null;
  picked: boolean;
  count: number;
  price: number | null;
  cents?: boolean;
  nights: number;
  stay: { from: string; to: string } | null;
  move: PriceMove | null;
  since: string | null;
  /** Prices for a changed stay are on their way. */
  checking: boolean;
  saving: boolean;
  isRemoving: boolean;
  /** Under the stay. */
  after?: ReactNode;
  onCompare: (opener: string) => void;
  /** Null where a hotel can't be taken off the list. */
  onRemove: ((offerKey: string) => void) | null;
}

export function HotelGroup(props: Readonly<HotelGroupProps>) {
  const {
    hotel,
    pickedName,
    picked,
    count,
    price,
    cents = false,
    nights,
    stay,
    move,
    since,
    checking,
    saving,
    isRemoving,
  } = props;
  const { onRemove } = props;
  const dates =
    stay && nights > 0
      ? `${daySpan(stay.from, stay.to)} · ${nights} ${nights === 1 ? "night" : "nights"}`
      : null;
  const name = hotel?.name ?? pickedName ?? "Hotel";
  const missing = !hotel && !checking;
  return (
    <Group
      title="Hotel"
      icon={<Bed />}
      price={price}
      cents={cents}
      waiting={checking}
      move={move}
      since={since}
      stay
    >
      <Row
        id="hotel"
        name="hotels"
        title={name}
        compare={
          count > 0
            ? {
                label: missing ? "Choose hotel" : "Compare",
                count: missing ? null : count,
                waiting: saving,
                onOpen: props.onCompare,
              }
            : null
        }
        details={
          hotel ? (
            <>
              <div className={styles.pair}>
                <strong>
                  {hotel.rating ? `${hotel.rating}-star hotel` : "Stay details"}
                </strong>
                {nights > 0 && (
                  <b>
                    {nights} {nights === 1 ? "night" : "nights"}
                  </b>
                )}
              </div>
              <p>{breakfastLine(hotel)}</p>
              {hotel.description && <p>{hotel.description}</p>}
              <p>{CANCELLATION_UNKNOWN}</p>
              <p>Stay total includes taxes and fees.</p>
              {hotel.stable_key && onRemove && (
                <button
                  type="button"
                  className={styles.quiet}
                  disabled={isRemoving}
                  onClick={() => onRemove(hotel.stable_key as string)}
                >
                  Stop tracking this hotel
                </button>
              )}
            </>
          ) : (
            <p>
              {checking
                ? "Checking hotel prices for your changes."
                : "Choose another hotel for a trip total."}
            </p>
          )
        }
      >
        <span className={styles.stayDates}>
          {[
            dates,
            price !== null && nights > 0
              ? `≈${formatPrice(price / nights)}/night`
              : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
        {missing ? (
          <span className={styles.warn}>
            {count > 0
              ? "Unavailable · Choose another hotel"
              : "No hotel price today"}
          </span>
        ) : (
          hotel && (
            <span className={styles.facts}>
              {[hotelFacts(hotel), picked ? null : "Cheapest"]
                .filter(Boolean)
                .join(" · ")}
            </span>
          )
        )}
      </Row>
      {props.after}
    </Group>
  );
}
