"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { ArrowLeft, ChevronDown } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type { ApiHotelOffer } from "@/lib/api";
import {
  formatDuration,
  formatFlightTime,
  formatPrice,
  getAirlineName,
} from "@/lib/format";
import {
  carrierNames,
  type LegOption,
  listNote,
  optionCarriers,
  optionPrice,
  pricingListText,
  type TripLegDetail,
  type TripTicketOut,
} from "@/lib/leg-board";
import {
  airportChange,
  breakfastLine,
  type ChipChoice,
  cheapestWaits,
  daySpan,
  type FlightSort,
  flightChips,
  flightName,
  forTravelers,
  type HotelSort,
  hotelChips,
  hotelFacts,
  isNarrowed,
  landsLater,
  type Narrowing,
  NO_NARROWING,
  narrowFlights,
  narrowHotels,
  stopsLine,
  toggleChip,
} from "@/lib/trip-board";
import { OptionFlights } from "./option-flights";
import styles from "./trip-detail.module.css";

/**
 * Keeps the option being looked at on screen when the layout changes under it, as
 * it does when a tablet is turned: the focused one, else the pick, else the first in view.
 */
function useKeepPlace(
  list: React.RefObject<HTMLDivElement | null>,
  pickedKey: string | null,
) {
  const place = useRef<{ key: string | null; width: number }>({
    key: null,
    width: 0,
  });
  const cards = useCallback(
    () => [
      ...(list.current?.querySelectorAll<HTMLElement>("[data-option]") ?? []),
    ],
    [list],
  );
  const note = useCallback(() => {
    const width = globalThis.innerWidth;
    // A scroll caused by the turn itself says nothing about what was being read.
    if (place.current.width !== 0 && place.current.width !== width) return;
    const box = list.current?.getBoundingClientRect();
    if (!box) return;
    const inView = (card: HTMLElement) => {
      const { top, bottom } = card.getBoundingClientRect();
      return bottom > box.top && top < box.bottom;
    };
    const seen = cards().filter(inView);
    const chosen =
      seen.find((card) => card.contains(document.activeElement)) ??
      seen.find((card) => card.dataset.option === pickedKey) ??
      seen[0];
    place.current = { key: chosen?.dataset.option ?? null, width };
  }, [cards, list, pickedKey]);

  useEffect(() => {
    let frame = 0;
    const restore = () => {
      if (globalThis.innerWidth === place.current.width) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const focused = cards().find((card) =>
          card.contains(document.activeElement),
        );
        const target =
          focused ??
          cards().find((card) => card.dataset.option === place.current.key);
        target?.scrollIntoView({ block: "center" });
        place.current = { ...place.current, width: globalThis.innerWidth };
      });
    };
    note();
    globalThis.addEventListener("resize", restore);
    return () => {
      cancelAnimationFrame(frame);
      globalThis.removeEventListener("resize", restore);
    };
  }, [cards, note]);
  return note;
}

interface ListFrame<Sort extends string> {
  title: string;
  subtitle: string;
  /** "flights" or "hotels". */
  kind: "flights" | "hotels";
  total: number;
  saved: ReactNode;
  /** The saved pick's key; null while the cheapest is tracked. */
  pickedKey: string | null;
  /** The keys on screen, in order, after search and filters. */
  shownKeys: string[];
  narrowing: Narrowing;
  onNarrow: (next: Narrowing) => void;
  chips: ChipChoice[];
  search: string;
  sort: Sort;
  sorts: { id: Sort; label: string }[];
  onSort: (sort: Sort) => void;
  note: string;
  column: string;
  busy: boolean;
  opener: string;
  onCheapest: () => void;
  onClose: () => void;
  children: ReactNode;
}

function Frame<Sort extends string>(props: Readonly<ListFrame<Sort>>) {
  const {
    kind,
    total,
    pickedKey,
    shownKeys,
    narrowing,
    onNarrow,
    chips,
    busy,
    onClose,
  } = props;
  const list = useRef<HTMLDivElement>(null);
  const note = useKeepPlace(list, pickedKey);
  const waitsId = useId();
  const narrowed = isNarrowed(narrowing);
  const pickShown = pickedKey !== null && shownKeys.includes(pickedKey);

  const jump = () => {
    const card = [
      ...(list.current?.querySelectorAll<HTMLElement>("[data-option]") ?? []),
    ].find((option) => option.dataset.option === pickedKey);
    card?.scrollIntoView({ block: "center" });
    card?.querySelector("button")?.focus({ preventScroll: true });
  };

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.veil} />
        <Dialog.Content
          ref={list}
          className={styles.picker}
          data-testid="compare-picker"
          aria-describedby={undefined}
          onScroll={note}
          onFocus={note}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            document
              .getElementById(props.opener)
              ?.focus({ preventScroll: true });
          }}
        >
          <div className={styles.pickerHead}>
            <div className={styles.pickerTop}>
              <button type="button" className={styles.back} onClick={onClose}>
                <ArrowLeft size={16} aria-hidden="true" />
                Back
              </button>
              <div>
                <Dialog.Title className={styles.pickerTitle}>
                  {props.title}
                </Dialog.Title>
                <p className={styles.pickerSub}>{props.subtitle}</p>
              </div>
            </div>
            <div className={styles.saved}>
              <span>{props.saved}</span>
              <span className={styles.savedButtons}>
                {pickShown && (
                  <button type="button" className={styles.jump} onClick={jump}>
                    Jump to pick
                  </button>
                )}
                {pickedKey !== null && (
                  <button
                    type="button"
                    className={styles.cheapest}
                    aria-disabled={narrowed || busy || undefined}
                    aria-describedby={
                      narrowed && shownKeys.length > 0 ? waitsId : undefined
                    }
                    onClick={() => !narrowed && !busy && props.onCheapest()}
                  >
                    Track cheapest
                  </button>
                )}
              </span>
            </div>
            <div className={styles.controls}>
              <div className={styles.searchRow}>
                <input
                  type="search"
                  className={styles.search}
                  aria-label={`Filter ${kind}`}
                  placeholder={props.search}
                  value={narrowing.query}
                  onChange={(event) =>
                    onNarrow({ ...narrowing, query: event.target.value })
                  }
                />
                <select
                  className={styles.sort}
                  aria-label={`Sort ${kind}`}
                  value={props.sort}
                  onChange={(event) => props.onSort(event.target.value as Sort)}
                >
                  {props.sorts.map(({ id, label }) => (
                    <option key={id} value={id}>
                      Sort: {label}
                    </option>
                  ))}
                </select>
              </div>
              {chips.length > 0 && (
                <div
                  className={styles.chips}
                  role="group"
                  aria-label={`Filter ${kind} by`}
                >
                  {chips.map(({ id, label }) => (
                    <button
                      key={id}
                      type="button"
                      className={styles.chip}
                      aria-pressed={narrowing.chips.includes(id)}
                      onClick={() =>
                        onNarrow({
                          ...narrowing,
                          chips: toggleChip(narrowing.chips, id),
                        })
                      }
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>
            {narrowed && shownKeys.length > 0 && (
              <p className={styles.waits} data-testid="narrowed">
                <span id={waitsId}>
                  {shownKeys.length} of {total} shown.{" "}
                  {pickedKey !== null && cheapestWaits(total, kind)}
                </span>
                <button
                  type="button"
                  className={styles.cheapest}
                  onClick={() => onNarrow(NO_NARROWING)}
                >
                  Clear filters
                </button>
              </p>
            )}
            <div className={styles.note}>
              <span>{props.note}</span>
              <b>{props.column}</b>
            </div>
          </div>
          <div
            className={styles.options}
            role="group"
            aria-label={props.title}
            aria-busy={busy || undefined}
          >
            {shownKeys.length === 0 ? (
              <div className={styles.empty} role="status">
                <b>
                  {total === 0
                    ? `No ${kind} listed today`
                    : `No ${kind} match your filters`}
                </b>
                {narrowed && (
                  <>
                    <p>
                      All {total} are still here without them. Your pick hasn't
                      changed.
                    </p>
                    <button
                      type="button"
                      className={styles.clear}
                      onClick={() => onNarrow(NO_NARROWING)}
                    >
                      Clear all filters
                    </button>
                  </>
                )}
              </div>
            ) : (
              props.children
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function OptionCard({
  optionKey,
  picked,
  busy,
  code,
  title,
  facts,
  warning,
  kind,
  price,
  nightly,
  onSelect,
  children,
}: Readonly<{
  optionKey: string;
  picked: boolean;
  busy: boolean;
  code?: string;
  title: string;
  facts: ReactNode;
  warning?: string | null;
  kind?: string;
  price: string;
  nightly?: string | null;
  onSelect: () => void;
  children?: ReactNode;
}>) {
  return (
    <div
      className={`${styles.card} ${picked ? styles.cardOn : ""} ${busy ? styles.cardWaiting : ""}`}
      data-option={optionKey}
    >
      <button
        type="button"
        className={styles.select}
        aria-pressed={picked}
        aria-disabled={busy || undefined}
        onClick={() => !busy && onSelect()}
      >
        {code && (
          <span className={styles.code} aria-hidden="true">
            {code}
          </span>
        )}
        <span className={styles.info}>
          <span className={styles.optionTitle}>
            {title}
            {picked && <span className={styles.yours}>Your pick</span>}
          </span>
          <span className={styles.optionFacts}>{facts}</span>
          {warning && <span className={styles.warn}>{warning}</span>}
        </span>
        <span className={styles.priceCol}>
          {kind && <span className={styles.kind}>{kind}</span>}
          <span className={styles.optionPrice}>{formatPrice(price)}</span>
          {nightly && <span className={styles.nightly}>{nightly}</span>}
          <span className={styles.cue} aria-hidden="true">
            {picked ? "Selected ✓" : "Select ›"}
          </span>
        </span>
      </button>
      {children}
    </div>
  );
}

const FLIGHT_SORTS: { id: FlightSort; label: string }[] = [
  { id: "price", label: "Price" },
  { id: "departure", label: "Depart" },
  { id: "duration", label: "Shortest" },
];

const DAY = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

/** What a listed price is for: the round trip, the ticket, or this flight alone. */
function columnLabel(leg: TripLegDetail, ticket: TripTicketOut): string {
  if (ticket.kind === "one_way") return "One way";
  if (ticket.kind !== "round_trip") return "Shared ticket";
  if ((ticket.leg_ids ?? [])[0] === leg.id) return "Round trip";
  return leg.board?.assumes_label
    ? `With ${flightName(leg.board.assumes_label)}`
    : "Round trip";
}

/** Every flight the last check listed for one leg. */
export function FlightPicker({
  leg,
  ticket,
  adults,
  outboundLabel,
  busy,
  opener,
  onPick,
  onClose,
}: Readonly<{
  leg: TripLegDetail;
  ticket: TripTicketOut;
  adults: number;
  /** The round trip's outbound pick, which this leg's list may still be updating for. */
  outboundLabel: string | null;
  busy: boolean;
  opener: string;
  onPick: (key: string | null) => void;
  onClose: () => void;
}>) {
  const [narrowing, setNarrowing] = useState<Narrowing>(NO_NARROWING);
  const [sort, setSort] = useState<FlightSort>("price");
  const [flightsOf, setFlightsOf] = useState<string | null>(null);
  const all = leg.board?.options ?? [];
  const priced = (option: LegOption) => optionPrice(option, leg, ticket, busy);
  const shown = narrowFlights(
    all,
    narrowing,
    sort,
    (option) => Number(priced(option).price),
    getAirlineName,
  );
  const updating = pricingListText(
    leg,
    ticket,
    outboundLabel ? flightName(outboundLabel) : null,
  );
  const waiting = busy || updating !== null;
  const named = (option: LegOption) =>
    [
      carrierNames(optionCarriers(option), getAirlineName),
      flightName(option.label),
    ]
      .filter(Boolean)
      .join(" ");
  const pick = all.find((option) => option.key === leg.picked_key);
  const cheapest = narrowFlights(
    all,
    NO_NARROWING,
    "price",
    (option) => Number(priced(option).price),
    getAirlineName,
  )[0];
  const role =
    ticket.kind === "round_trip"
      ? (ticket.leg_ids ?? [])[1] === leg.id
        ? "Return"
        : "Outbound"
      : null;
  let saved: ReactNode = <strong>No flights listed today</strong>;
  if (pick)
    saved = (
      <>
        <strong>Tracking</strong> {named(pick)}
      </>
    );
  else if (leg.picked_key)
    saved = (
      <>
        <strong>Unavailable:</strong>{" "}
        {flightName(leg.picked_label ?? leg.picked_key)}
      </>
    );
  else if (cheapest)
    saved = (
      <>
        <strong>Tracking the cheapest:</strong> {named(cheapest)}
      </>
    );

  return (
    <Frame<FlightSort>
      title={`${leg.origin} → ${leg.destination} · ${DAY.format(new Date(`${leg.depart_date}T00:00:00Z`)).replace(",", "")}`}
      subtitle={[
        `${all.length} ${all.length === 1 ? "flight" : "flights"}`,
        role,
      ]
        .filter(Boolean)
        .join(" · ")}
      kind="flights"
      total={all.length}
      saved={saved}
      pickedKey={leg.picked_key ?? null}
      shownKeys={shown.map((option) => option.key)}
      narrowing={narrowing}
      onNarrow={setNarrowing}
      chips={flightChips(all, getAirlineName)}
      search="Filter airline, # or hub…"
      sort={sort}
      sorts={FLIGHT_SORTS}
      onSort={setSort}
      note={updating ?? listNote(leg, ticket, busy) ?? forTravelers(adults)}
      column={columnLabel(leg, ticket)}
      busy={waiting}
      opener={opener}
      onCheapest={() => onPick(null)}
      onClose={onClose}
    >
      {shown.map((option) => {
        const { price, from } = priced(option);
        const connects = (option.segments ?? []).length > 1;
        const open = connects && flightsOf === option.key;
        const change = airportChange(option);
        const listId = `connection-${option.key}`;
        return (
          <OptionCard
            key={option.key}
            optionKey={option.key}
            picked={option.key === leg.picked_key}
            busy={waiting}
            code={optionCarriers(option).slice(0, 2).join("/")}
            title={
              option.departure_time && option.arrival_time
                ? [
                    `${formatFlightTime(option.departure_time)} → ${formatFlightTime(option.arrival_time)}`,
                    landsLater(option),
                  ]
                    .filter(Boolean)
                    .join(" ")
                : flightName(option.label)
            }
            facts={
              <>
                <b>{carrierNames(optionCarriers(option), getAirlineName)}</b>
                {" · "}
                {[
                  flightName(option.label),
                  stopsLine(option),
                  option.duration_minutes
                    ? formatDuration(option.duration_minutes)
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </>
            }
            warning={change ? `Change airports · ${change}` : null}
            kind={from ? "from" : "confirmed"}
            price={price}
            onSelect={() => onPick(option.key)}
          >
            {connects && (
              <button
                type="button"
                className={styles.connection}
                aria-expanded={open}
                aria-controls={open ? listId : undefined}
                onClick={() => setFlightsOf(open ? null : option.key)}
              >
                <span>
                  {open ? "Hide" : "Show"} connection details
                  <span className="sr-only">
                    {" "}
                    for {flightName(option.label)}
                  </span>
                </span>
                <ChevronDown size={16} aria-hidden="true" />
              </button>
            )}
            {open && (
              <OptionFlights
                id={listId}
                option={option}
                legDate={leg.depart_date}
              />
            )}
          </OptionCard>
        );
      })}
    </Frame>
  );
}

const HOTEL_SORTS: { id: HotelSort; label: string }[] = [
  { id: "price", label: "Price" },
  { id: "rating", label: "Rating" },
];

/** Every hotel the last check listed. */
export function HotelPicker({
  hotels,
  city,
  nights,
  stay,
  pickedKey,
  pickedName,
  busy,
  opener,
  onPick,
  onClose,
}: Readonly<{
  hotels: ApiHotelOffer[];
  city: string | null;
  nights: number;
  stay: { from: string; to: string } | null;
  pickedKey: string | null;
  pickedName: string | null;
  busy: boolean;
  opener: string;
  onPick: (hotel: ApiHotelOffer | null) => void;
  onClose: () => void;
}>) {
  const [narrowing, setNarrowing] = useState<Narrowing>(NO_NARROWING);
  const [sort, setSort] = useState<HotelSort>("price");
  const shown = narrowHotels(hotels, narrowing, sort);
  const keyOf = (hotel: ApiHotelOffer) => hotel.stable_key ?? hotel.id;
  const pick = hotels.find(
    (hotel) => hotel.stable_key === pickedKey && pickedKey !== null,
  );
  const cheapest = narrowHotels(hotels, NO_NARROWING, "price")[0];
  const nightsText =
    nights > 0 ? `${nights} ${nights === 1 ? "night" : "nights"}` : null;
  let saved: ReactNode = <strong>No hotels listed today</strong>;
  if (pick)
    saved = (
      <>
        <strong>Tracking</strong> {pick.name} ({formatPrice(pick.price)})
      </>
    );
  else if (pickedKey)
    saved = (
      <>
        <strong>Unavailable:</strong> {pickedName ?? "your hotel"}
      </>
    );
  else if (cheapest)
    saved = (
      <>
        <strong>Tracking the cheapest:</strong> {cheapest.name} (
        {formatPrice(cheapest.price)})
      </>
    );

  return (
    <Frame<HotelSort>
      title={[city ? `${city} hotels` : "Hotels", nightsText]
        .filter(Boolean)
        .join(" · ")}
      subtitle={`${hotels.length} ${hotels.length === 1 ? "hotel" : "hotels"}`}
      kind="hotels"
      total={hotels.length}
      saved={saved}
      pickedKey={pickedKey}
      shownKeys={shown.map(keyOf)}
      narrowing={narrowing}
      onNarrow={setNarrowing}
      chips={hotelChips(hotels)}
      search="Filter hotel or area…"
      sort={sort}
      sorts={HOTEL_SORTS}
      onSort={setSort}
      note={[stay ? daySpan(stay.from, stay.to) : null, nightsText]
        .filter(Boolean)
        .join(" · ")}
      column="Full stay"
      busy={busy}
      opener={opener}
      onCheapest={() => onPick(null)}
      onClose={onClose}
    >
      {shown.map((hotel) => (
        <OptionCard
          key={keyOf(hotel)}
          optionKey={keyOf(hotel)}
          picked={pick === hotel}
          busy={busy || !hotel.stable_key}
          title={hotel.name}
          facts={[hotelFacts(hotel), breakfastLine(hotel)]
            .filter(Boolean)
            .join(" · ")}
          price={hotel.price}
          nightly={
            nights > 0
              ? `${formatPrice(Number(hotel.price) / nights)}/night`
              : null
          }
          onSelect={() => onPick(hotel)}
        />
      ))}
    </Frame>
  );
}
