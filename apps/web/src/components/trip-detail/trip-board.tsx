"use client";

import {
  ArrowLeft,
  CalendarDays,
  ChevronDown,
  Clock,
  Ellipsis,
  MessageSquare,
  Plane,
  Users,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { type AlertPrefs, alertPrices } from "@/lib/alert-line";
import type {
  ApiHotelOffer,
  PickedHotel,
  PurchaseKind,
  TripDetail,
} from "@/lib/api";
import { BOOK_COPY } from "@/lib/booking";
import { formatDateTime, formatPrice } from "@/lib/format";
import { isPricing, SLOW_PRICING_MS, SLOW_PRICING_TEXT } from "@/lib/leg-board";
import type { DailyPricePoint } from "@/lib/price-history";
import { PURCHASE_COPY, PURCHASE_KINDS, purchaseOf } from "@/lib/purchases";
import {
  alertFollows,
  alertStatus,
  dateSpan,
  dayBefore,
  priceMove,
  recentPoints,
  ticketTitle,
  typicalOf,
} from "@/lib/trip-board";
import { FlightPicker, HotelPicker } from "./compare-picker";
import { FlightGroups, HotelGroup } from "./itinerary";
import { PriceBoard } from "./price-board";
import {
  AlertSheet,
  type BillLine,
  BillSheet,
  HistorySheet,
  type MenuEntry,
  MenuSheet,
  RenameSheet,
  Sheet,
  type SheetName,
} from "./sheets";
import styles from "./trip-detail.module.css";

const SHEET_TITLES: Record<SheetName, string> = {
  more: "Trip actions",
  alert: "Edit price alert",
  bill: "Price breakdown",
  history: "Price history",
  schedule: "Price checks",
  rename: "Rename trip",
  delete: "Delete this trip?",
};

const HOTEL = "hotel";

/**
 * Which comparison is open, kept in the browser's history so Back closes it. It adds
 * one entry while open and takes it away on closing, so the next Back leaves the trip.
 */
function useComparison() {
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    const read = () =>
      setOpen(
        (globalThis.history.state as { vptCompare?: string } | null)
          ?.vptCompare ?? null,
      );
    read();
    globalThis.addEventListener("popstate", read);
    return () => globalThis.removeEventListener("popstate", read);
  }, []);
  const show = useCallback((id: string) => {
    globalThis.history.pushState({ vptCompare: id }, "");
    setOpen(id);
  }, []);
  const close = useCallback(() => {
    setOpen(null);
    if (
      (globalThis.history.state as { vptCompare?: string } | null)?.vptCompare
    )
      globalThis.history.back();
  }, []);
  return { open, show, close };
}

export interface TripBoardProps {
  /** The trip as it reads now, a pick being saved included. */
  trip: TripDetail;
  sides: { trackFlights: boolean; trackHotels: boolean };
  prices: { total: number | null; flight: number | null; hotel: number | null };
  /** The flights' price is the last pick's until the new one is checked. */
  old: boolean;
  checking: boolean;
  /** Each day's checks of these flights, and of this hotel whatever the flights were. Oldest first. */
  days: DailyPricePoint[];
  hotelDays: DailyPricePoint[];
  hotels: ApiHotelOffer[];
  hotel: ApiHotelOffer | null;
  pickedHotel: PickedHotel | null;
  hotelChecking: boolean;
  hotelNote: string | null;
  nights: number;
  target: number | null;
  busyLegId: string | null;
  busy: {
    hotel: boolean;
    refresh: boolean;
    status: boolean;
    remove: boolean;
    delete: boolean;
  };
  splitNote: ReactNode;
  /** The bought sides' records. */
  records: ReactNode;
  /** Stands in for the board and itinerary: before the first price, or with everything bought. */
  instead?: ReactNode;
  canBook: (kind: PurchaseKind) => boolean;
  chat: {
    open: boolean;
    toggle: (open: boolean) => void;
    panel: ReactNode;
  } | null;
  onPick: (legId: string, key: string | null) => void;
  onGrouping: (legId: string, separate: boolean) => void;
  onPickHotel: (hotel: ApiHotelOffer | null) => void;
  onRemoveHotel: (offerKey: string) => void;
  onSaveAlert: (prefs: AlertPrefs) => Promise<boolean>;
  onRefresh: () => void;
  onTracking: (on: boolean) => void;
  onRename: (name: string) => Promise<boolean>;
  onDelete: () => void;
  onBook: (kind: PurchaseKind) => void;
  onMarkBought: (kind: PurchaseKind) => void;
  /** The dialogs the old page shares. */
  children?: ReactNode;
}

/** The redesigned trip page: one tracked price, the itinerary it is for, and everything else a press away. */
export function TripBoard(props: Readonly<TripBoardProps>) {
  const {
    trip,
    sides,
    prices,
    old,
    days,
    hotelDays,
    hotels,
    hotel,
    pickedHotel,
    nights,
    busyLegId,
    busy,
    chat,
  } = props;
  const router = useRouter();
  const [sheet, setSheet] = useState<{
    name: SheetName;
    opener: string;
  } | null>(null);
  const comparison = useComparison();
  const opener = useRef("trip-title");
  const closeSheet = () => setSheet(null);

  const legs = trip.legs ?? [];
  const tickets = sides.trackFlights ? (trip.tickets ?? []) : [];
  const both = sides.trackFlights && sides.trackHotels;
  const covers = both
    ? "Flights + hotel"
    : sides.trackFlights
      ? "Flights"
      : "Hotel";
  const paused = trip.status === "paused";
  const adults = trip.adults ?? 1;
  const people = `${adults} ${adults === 1 ? "adult" : "adults"}`;
  const stayFrom = trip.hotel_prefs?.check_in ?? trip.depart_date;
  const stayTo = trip.hotel_prefs?.check_in
    ? trip.hotel_prefs.check_out
    : trip.return_date;
  const stay = stayFrom && stayTo ? { from: stayFrom, to: stayTo } : null;

  // One comparison day for the board and both sides, so the two changes add up to the total's.
  const points = recentPoints(days, (row) =>
    both ? row.total : sides.trackFlights ? row.minFlight : row.minHotel,
  );
  const before = dayBefore(points);
  const beforeRow = days.find((row) => row.day === before?.day);
  const hotelBefore = beforeRow
    ? { value: beforeRow.minHotel, label: beforeRow.label }
    : dayBefore(recentPoints(hotelDays, (row) => row.minHotel));
  const typical = typicalOf(points);

  const pricing = isPricing(tickets);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!pricing) return;
    const timer = setTimeout(() => setSlow(true), SLOW_PRICING_MS);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [pricing]);

  const held = old
    ? { total: null, flight: null, hotel: prices.hotel }
    : alertPrices(prices, sides);
  const watched =
    trip.alert?.threshold_type === "flight_total"
      ? held.flight
      : trip.alert?.threshold_type === "hotel_total"
        ? held.hotel
        : held.total;
  let message: string | null = null;
  if (old || props.checking) message = "Checking the ticket price…";
  else if (props.hotelNote) message = props.hotelNote;
  else if (prices.total === null)
    message = tickets.some((ticket) => ticket.status === "failed")
      ? "The total returns when this fare can be checked."
      : "Choose an available option for a total.";
  else if (points.length < 2) message = "History starts with this selection.";

  const openSheet = (name: SheetName, from: string) =>
    setSheet({ name, opener: from });
  const compare = (id: string, from: string) => {
    opener.current = from;
    comparison.show(id);
  };
  const checked = trip.last_refreshed
    ? `Checked ${formatDateTime(trip.last_refreshed).replace(", ", " at ")}`
    : "Not checked yet";
  const schedule = (id: string) => (
    <button
      type="button"
      id={id}
      className={styles.schedule}
      onClick={() => openSheet("schedule", id)}
    >
      <Clock size={16} aria-hidden="true" />
      <span>
        {paused && "Paused · "}
        {checked}
      </span>
      <ChevronDown size={16} aria-hidden="true" />
    </button>
  );

  const openSides = PURCHASE_KINDS.filter((kind) =>
    kind === "flight" ? sides.trackFlights : sides.trackHotels,
  );
  const tracked = openSides.length > 0;
  const then = (run: () => void) => () => {
    closeSheet();
    run();
  };
  const swap = (name: SheetName) => () =>
    setSheet((current) => current && { ...current, name });
  const menu: MenuEntry[] = [
    ...(tracked && !props.instead
      ? [
          { label: "Edit price alert", onPress: swap("alert") },
          { label: "Price breakdown", onPress: swap("bill") },
        ]
      : []),
    ...(tracked
      ? [{ label: "Check schedule & refresh", onPress: swap("schedule") }]
      : []),
    ...(props.instead
      ? []
      : openSides.flatMap((kind) => [
          {
            label: BOOK_COPY[kind].button,
            onPress: then(() => props.onBook(kind)),
            disabled:
              !props.canBook(kind) ||
              (kind === "flight" ? prices.flight : prices.hotel) === null,
          },
          {
            label: PURCHASE_COPY[kind].button,
            onPress: then(() => props.onMarkBought(kind)),
          },
        ])),
    { label: "Rename trip", onPress: swap("rename") },
    {
      label: "Edit trip",
      onPress: then(() => router.push(`/trips/${trip.id}/edit`)),
    },
    {
      label: trip.status === "active" ? "Pause tracking" : "Resume tracking",
      onPress: then(() => props.onTracking(trip.status !== "active")),
      disabled: busy.status,
    },
    { label: "Delete trip", onPress: swap("delete"), danger: true },
  ];

  const billLines: BillLine[] = [
    ...tickets.map((ticket, index) => ({
      label: [
        ticketTitle(ticket, index, tickets.length).split(" · ")[0],
        tickets.length > 1 &&
          legs
            .filter((leg) => leg.ticket_id === ticket.id)
            .map((leg) => `${leg.origin} → ${leg.destination}`)
            .join(", "),
      ]
        .filter(Boolean)
        .join(" · "),
      amount:
        !old && ticket.status === "ok" && ticket.price != null
          ? Number(ticket.price)
          : null,
    })),
    ...(sides.trackHotels
      ? [
          {
            label:
              nights > 0
                ? `Hotel · ${nights} ${nights === 1 ? "night" : "nights"}`
                : "Hotel",
            amount: prices.hotel,
          },
        ]
      : []),
  ];
  const paid: BillLine[] = PURCHASE_KINDS.flatMap((kind) => {
    const purchase = purchaseOf(trip.purchases ?? [], kind);
    return purchase
      ? [
          {
            label:
              kind === "flight" ? "Flights you bought" : "Hotel you booked",
            amount: Number(purchase.price),
          },
        ]
      : [];
  });
  const extras: BillLine[] = (trip.receipt?.extra_costs ?? []).map(
    ({ label, amount }) => ({ label, amount: Number(amount) }),
  );
  const estimate =
    trip.receipt?.estimated_total != null && !old && prices.total !== null
      ? Number(trip.receipt.estimated_total)
      : null;

  const failed = tickets.some((ticket) => ticket.status === "failed");
  const openLeg = legs.find((leg) => leg.id === comparison.open);
  const openTicket = tickets.find((ticket) => ticket.id === openLeg?.ticket_id);
  const firstLeg = legs.find(
    (leg) => leg.id === (openTicket?.leg_ids ?? [])[0],
  );
  const since = before?.label ?? null;

  return (
    <div className={styles.page} data-scroll="page" data-testid="trip-board">
      <header className={styles.band}>
        <div className={styles.bandInner}>
          <Link href="/trips" className={styles.brand}>
            <span className={styles.brandTile} aria-hidden="true">
              <Plane size={19} />
            </span>
            Vacation Price Tracker
          </Link>
          <nav className={styles.nav} aria-label="Main">
            <Link href="/trips" className={styles.navLink}>
              <ArrowLeft size={18} aria-hidden="true" />
              Trips
            </Link>
            {chat && (
              <button
                type="button"
                className={styles.navLink}
                aria-expanded={chat.open}
                onClick={() => chat.toggle(!chat.open)}
              >
                <MessageSquare size={18} aria-hidden="true" />
                Chat
              </button>
            )}
            <span className={styles.theme}>
              <ThemeToggle />
            </span>
          </nav>
        </div>
      </header>
      {props.children}

      <div className={styles.shell}>
        <div className={styles.title}>
          <div>
            <h1 className={styles.name} id="trip-title" tabIndex={-1}>
              {trip.name}
            </h1>
            <p className={styles.when}>
              <span>
                <CalendarDays size={17} aria-hidden="true" />
                {dateSpan(trip.depart_date, trip.return_date)}
              </span>
              <span>
                <Users size={17} aria-hidden="true" />
                {people}
              </span>
            </p>
          </div>
          <div className={styles.actions}>
            {tracked && schedule("open-schedule")}
            <button
              type="button"
              id="open-more"
              className={styles.more}
              aria-label="Trip actions"
              disabled={busy.delete}
              onClick={() => openSheet("more", "open-more")}
            >
              <Ellipsis size={23} aria-hidden="true" />
            </button>
          </div>
        </div>

        {props.instead ?? (
          <div className={styles.columns}>
            <div className={styles.notices}>
              {(trip.status === "error" || trip.status === "expired") && (
                <p className={styles.notice}>
                  {trip.status === "expired"
                    ? "This trip's dates have passed, so it isn't checked any more."
                    : "Tracking stopped after an error."}
                </p>
              )}
              {failed && (
                <div className={styles.notice} role="alert">
                  Couldn't check this fare.
                  <button
                    type="button"
                    className={styles.noticeButton}
                    aria-disabled={busy.refresh || undefined}
                    onClick={() => !busy.refresh && props.onRefresh()}
                  >
                    {busy.refresh ? "Checking…" : "Try again"}
                  </button>
                </div>
              )}
              {slow && (
                <p className={styles.notice} role="status">
                  {SLOW_PRICING_TEXT}
                </p>
              )}
              {props.splitNote && (
                <div className={styles.notice}>{props.splitNote}</div>
              )}
            </div>
            <PriceBoard
              covers={covers}
              paused={paused}
              total={prices.total}
              old={old}
              message={message}
              move={old ? null : priceMove(prices.total, before?.value)}
              since={since}
              points={points}
              typical={typical}
              target={props.target}
              alertText={alertStatus(trip.alert, held, paused)}
              onOpen={openSheet}
            />
            <div className={styles.list} data-testid="itinerary">
              {props.records}
              {sides.trackFlights && (
                <FlightGroups
                  legs={legs}
                  tickets={tickets}
                  move={
                    old ? null : priceMove(prices.flight, beforeRow?.minFlight)
                  }
                  since={since}
                  busyLegId={busyLegId}
                  onCompare={compare}
                  onGrouping={props.onGrouping}
                  onRetry={props.onRefresh}
                />
              )}
              {sides.trackHotels && (
                <HotelGroup
                  hotel={hotel}
                  pickedName={pickedHotel?.name ?? null}
                  picked={pickedHotel !== null}
                  count={hotels.length}
                  price={prices.hotel}
                  nights={nights}
                  stay={stay}
                  move={priceMove(prices.hotel, hotelBefore?.value)}
                  since={hotelBefore?.label ?? null}
                  checking={props.hotelChecking}
                  saving={busy.hotel}
                  isRemoving={busy.remove}
                  onCompare={(from) => compare(HOTEL, from)}
                  onRemove={props.onRemoveHotel}
                />
              )}
              <div className={styles.foot}>
                {schedule("open-schedule-foot")}
              </div>
            </div>
          </div>
        )}
      </div>

      <nav className={styles.tabs} aria-label="Trips and chat">
        <Link
          href="/trips"
          className={`${styles.tab} ${chat?.open ? "" : styles.tabOn}`}
          aria-current={chat?.open ? undefined : "page"}
        >
          <Plane size={20} aria-hidden="true" />
          Trips
        </Link>
        {chat && (
          <button
            type="button"
            className={`${styles.tab} ${chat.open ? styles.tabOn : ""}`}
            aria-expanded={chat.open}
            onClick={() => chat.toggle(!chat.open)}
          >
            <MessageSquare size={19} aria-hidden="true" />
            Chat
          </button>
        )}
      </nav>
      {chat && (
        <div
          className={styles.chat}
          style={{ display: chat.open ? undefined : "none" }}
        >
          {chat.panel}
        </div>
      )}

      {openLeg && openTicket && !props.instead && (
        <FlightPicker
          key={openLeg.id}
          leg={openLeg}
          ticket={openTicket}
          adults={adults}
          outboundLabel={
            firstLeg && firstLeg.id !== openLeg.id
              ? (firstLeg.picked_label ?? null)
              : null
          }
          busy={busyLegId !== null}
          opener={opener.current}
          onPick={(key) => {
            if (key !== (openLeg.picked_key ?? null))
              props.onPick(openLeg.id, key);
            comparison.close();
          }}
          onClose={comparison.close}
        />
      )}
      {comparison.open === HOTEL && sides.trackHotels && !props.instead && (
        <HotelPicker
          hotels={hotels}
          city={trip.hotel_prefs?.city ?? null}
          nights={nights}
          stay={stay}
          pickedKey={pickedHotel?.key ?? null}
          pickedName={pickedHotel?.name ?? null}
          busy={busy.hotel}
          opener={opener.current}
          onPick={(next) => {
            if ((next?.stable_key ?? null) !== (pickedHotel?.key ?? null))
              props.onPickHotel(next);
            comparison.close();
          }}
          onClose={comparison.close}
        />
      )}

      {/* One dialog for them all: going from the menu to another never closes it, so focus stays in. */}
      {sheet && (
        <Sheet
          title={SHEET_TITLES[sheet.name]}
          opener={sheet.opener}
          onClose={closeSheet}
        >
          {sheet.name === "more" && <MenuSheet entries={menu} />}
          {sheet.name === "alert" && (
            <AlertSheet
              trip={trip}
              now={
                watched === null
                  ? "Waiting for a price"
                  : `Currently ${formatPrice(watched)}`
              }
              covers={
                both
                  ? "Flights and hotel for your group. Extras are excluded."
                  : sides.trackFlights
                    ? "Flights for your group."
                    : "Hotel for your group."
              }
              onSave={props.onSaveAlert}
              onClose={closeSheet}
            />
          )}
          {sheet.name === "bill" && (
            <BillSheet
              about={[
                trip.name,
                people,
                sides.trackFlights && cabin(trip.flight_prefs?.cabin),
              ]
                .filter(Boolean)
                .join(" · ")}
              lines={billLines}
              paid={paid}
              total={old ? null : prices.total}
              follows={alertFollows(trip.alert, held, paused)}
              extras={extras}
              estimate={estimate}
            />
          )}
          {sheet.name === "history" && (
            <HistorySheet
              covers={covers}
              points={points}
              now={old ? null : prices.total}
              typical={typical}
              target={props.target}
            />
          )}
          {sheet.name === "schedule" && (
            <>
              <p>
                {trip.name} · {dateSpan(trip.depart_date, trip.return_date)}
              </p>
              <div className={styles.pair}>
                <span>Last checked</span>
                <b>
                  {trip.last_refreshed
                    ? formatDateTime(trip.last_refreshed)
                    : "Not yet"}
                </b>
              </div>
              <hr />
              <p>
                {paused
                  ? "Tracking is paused. Resume it for a check every morning."
                  : "We check every morning."}
              </p>
              <button
                type="button"
                className={styles.save}
                disabled={busy.refresh}
                onClick={props.onRefresh}
              >
                {busy.refresh ? "Checking…" : "Refresh prices"}
              </button>
            </>
          )}
          {sheet.name === "rename" && (
            <RenameSheet
              name={trip.name}
              onSave={async (name) => {
                if (await props.onRename(name))
                  setSheet((current) =>
                    current?.name === "rename" ? null : current,
                  );
              }}
            />
          )}
          {sheet.name === "delete" && (
            <>
              <p>
                This permanently deletes {trip.name} and all its price history.
              </p>
              <button
                type="button"
                className={`${styles.save} ${styles.delete}`}
                disabled={busy.delete}
                onClick={props.onDelete}
              >
                Delete trip
              </button>
              <button
                type="button"
                className={styles.menuItem}
                onClick={closeSheet}
              >
                Cancel
              </button>
            </>
          )}
        </Sheet>
      )}
    </div>
  );
}

const CABINS: Record<string, string> = {
  economy: "Economy",
  premium_economy: "Premium economy",
  business: "Business",
  first: "First class",
};

function cabin(code: string | null | undefined): string {
  return CABINS[code ?? "economy"] ?? "";
}
