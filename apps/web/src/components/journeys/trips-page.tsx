"use client";

import {
  Bell,
  CalendarDays,
  ChevronRight,
  Clock,
  Ellipsis,
  MapPin,
  Pencil,
  Plane,
  Plus,
  RefreshCw,
  Settings,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import compare from "@/components/compare/compare.module.css";
import { localToday } from "@/components/compare/search-sheet";
import { problemText } from "@/components/compare/use-comparison";
import { BoardPage } from "@/components/trip-detail/board-page";
import {
  type BillLine,
  BillSheet,
  RenameSheet,
  Sheet,
} from "@/components/trip-detail/sheets";
import shared from "@/components/trip-detail/trip-detail.module.css";
import { useAuth } from "@/context/AuthContext";
import { useFeatures } from "@/context/FeaturesContext";
import { useSSE } from "@/hooks/use-sse";
import { alertPrices } from "@/lib/alert-line";
import { ApiError, api, type TripInsight, type TripResponse } from "@/lib/api";
import { paymentsNote, remainingAlert } from "@/lib/bought";
import { type Comparison, offersNearby } from "@/lib/compare";
import { refreshErrorCopy } from "@/lib/limits";
import { isStarted, pauseProblem, type TripDraft } from "@/lib/new-trip";
import { PINPOINTS_URL, previewOf, stillWaiting } from "@/lib/pinpoints";
import { useWaitingRoute } from "@/lib/pinpoints-store";
import type { Plan } from "@/lib/plan";
import { formatMoney, nothingLeftToTrack } from "@/lib/purchases";
import { errorMessage, logClientEvent } from "@/lib/telemetry";
import { alertFollows, centsShown, trackingOf } from "@/lib/trip-board";
import { savedForm } from "@/lib/trip-form-store";
import { placeForAirport } from "@/lib/trip-suggestions";
import {
  activeText,
  comparisonRow,
  pacificTime,
  type TripRowView,
  tripDays,
  tripRoute,
  tripRow,
} from "@/lib/trips-list";
import { AlertsSheet } from "./alerts-sheet";
import { CapacitySheet } from "./capacity-sheet";
import styles from "./journeys.module.css";
import { watchRefresh } from "./watch-refresh";

const RELOAD_MS = 1_500;
const menuId = (tripId: string) => `trip-menu-${tripId}`;

type Open =
  | { kind: "menu" | "alerts" | "bill" | "rename" | "delete"; trip: TripResponse }
  | { kind: "full"; trip: TripResponse; why: string }
  | null;

interface Loaded {
  trips: TripResponse[];
  draft: TripDraft | null;
  comparison: Comparison | null;
}

const number = (value: string | null | undefined) =>
  value == null ? null : Number(value);

/** The trips list: what each costs, how it moved, and when it is checked next. */
export function TripsPage() {
  const router = useRouter();
  const { user } = useAuth();
  const { compareWeeks } = useFeatures();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [insights, setInsights] = useState<Map<string, TripInsight>>(new Map());
  const [plan, setPlan] = useState<Plan | null>(null);
  const [local, setLocal] = useState<string | null>(null);
  /** The form left here began as a Pinpoints route. */
  const [fromPinpoints, setFromPinpoints] = useState(false);
  const [open, setOpen] = useState<Open>(null);
  const [checking, setChecking] = useState(false);
  const turn = useRef(0);

  const held = useWaitingRoute();
  const route = held && user ? stillWaiting(held, user.id) : null;
  const waits = route && !("ended" in route) ? route : null;
  // Reviewed before signing in: its form is next.
  const accepted = held?.stage === "accepted" && user !== null;
  useEffect(() => {
    if (accepted) router.replace("/trips/new?pinpoints=1");
  }, [accepted, router]);

  const load = useCallback(async () => {
    turn.current += 1;
    const mine = turn.current;
    try {
      const [list, draft, comparison] = await Promise.all([
        api.trips.list(1, 50),
        api.drafts.current().catch(() => null),
        compareWeeks ? api.comparisons.newest().catch(() => null) : null,
      ]);
      if (mine !== turn.current) return;
      setLoaded({ trips: list.data, draft, comparison });
      setFailed(null);
    } catch (error) {
      if (mine !== turn.current) return;
      setFailed(problemText(error));
      logClientEvent("trip.load.failed", {
        message: errorMessage(error),
        level: "warn",
      });
      return;
    }
    // Neither holds up the list, nor hides it when it fails.
    api.insights.get().then(
      ({ data }) =>
        mine === turn.current &&
        setInsights(new Map(data.trips.map((each) => [each.trip_id, each]))),
      () => {},
    );
    api.billing.plan().then(
      (next) => mine === turn.current && setPlan(next),
      () => {},
    );
  }, [compareWeeks]);
  useEffect(() => {
    void load();
    return () => {
      turn.current += 1;
    };
  }, [load]);
  useEffect(() => {
    if (!user) return;
    const kept = savedForm(user.id, localToday());
    setFromPinpoints(Boolean(kept?.arrival));
    if (kept && (kept.arrival || isStarted(kept.form)))
      setLocal(
        kept.form.kind === "multi_city"
          ? (kept.form.flights[0]?.destination ?? "")
          : kept.form.destination || kept.form.city,
      );
  }, [user]);

  // A refresh lands trip by trip: one reload for a burst of them.
  const later = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const soon = useCallback(() => {
    clearTimeout(later.current);
    later.current = setTimeout(() => void load(), RELOAD_MS);
  }, [load]);
  useEffect(() => () => clearTimeout(later.current), []);
  useSSE({ autoConnect: true, onPriceUpdate: soon });
  // Gone off line, the reload fails and the page says so. Back on line, it catches up by itself.
  useEffect(() => {
    for (const event of ["online", "offline"])
      globalThis.addEventListener(event, soon);
    return () => {
      for (const event of ["online", "offline"])
        globalThis.removeEventListener(event, soon);
    };
  }, [soon]);

  const refresh = async (trip: TripResponse | null) => {
    if (checking) return;
    setChecking(true);
    try {
      const { data } = await (trip
        ? api.trips.refresh(trip.id)
        : api.trips.refreshAll());
      toast.info("Checking prices…");
      const result = await watchRefresh(data.refresh_group_id);
      if (result === "done") toast.success("Prices checked");
      else if (result === "some")
        toast.warning("Some prices couldn't be checked");
      else if (result === "failed")
        toast.error("Prices couldn't be checked. Your last prices are still here.");
      await load();
    } catch (error) {
      toast.error(refreshErrorCopy(error)?.message ?? problemText(error));
    } finally {
      setChecking(false);
    }
  };

  const track = async (
    trip: TripResponse,
    on: boolean,
    pause?: TripResponse,
  ): Promise<string | null> => {
    let paused = false;
    try {
      paused = await api.trips.updateStatus(
        trip.id,
        on ? "active" : "paused",
        pause?.id,
      );
    } catch (error) {
      if ((error as { pausingHelps?: boolean }).pausingHelps && !pause) {
        setOpen({ kind: "full", trip, why: problemText(error) });
        return null;
      }
      const why = problemText(error);
      if (pause) {
        // Without an answer, the list shows what was saved.
        void load();
        return pauseProblem(
          why,
          pause.name,
          error instanceof ApiError ? error.status : null,
        );
      }
      toast.error(why);
      return why;
    }
    setOpen(null);
    toast.success(
      on
        ? `Tracking ${trip.name}${pause && paused ? `. ${pause.name} is paused.` : ""}`
        : "Tracking paused",
    );
    await load();
    return null;
  };
  const remove = async (trip: TripResponse) => {
    try {
      await api.trips.delete(trip.id);
      setOpen(null);
      toast.success("Trip deleted");
      await load();
    } catch (error) {
      toast.error(problemText(error));
    }
  };
  const rename = async (trip: TripResponse, name: string) => {
    try {
      await api.trips.update(trip.id, { name });
      setOpen(null);
      toast.success("Trip renamed");
      await load();
    } catch (error) {
      toast.error(problemText(error));
    }
  };

  const trips = loaded?.trips ?? [];
  const empty = loaded !== null && trips.length === 0;
  const draft = loaded?.draft ?? null;
  const continues = local !== null || draft !== null;
  const now = new Date();
  const last = comparisonRow(loaded?.comparison ?? null, placeForAirport);
  const place = (code: string) => placeForAirport(code) ?? code;

  const newTrip = (
    <Link href="/trips/new" id="new-trip" className={compare.yellow}>
      <Plus size={19} aria-hidden="true" />
      New trip
    </Link>
  );

  let list: ReactNode = null;
  if (!loaded && !failed)
    list = (
      <div className={styles.skeleton} role="status">
        <span className="sr-only">Loading your trips…</span>
      </div>
    );
  else if (empty)
    list = (
      <div className={styles.empty}>
        <span className={styles.runway} aria-hidden="true">
          <Plane size={38} />
        </span>
        <h2>Your first trip starts here</h2>
        <p>
          Pick your flights or hotel. We'll check the price and let you know
          when it drops.
        </p>
        {!continues && newTrip}
        <a href={PINPOINTS_URL} className={styles.textLink}>
          <MapPin size={17} aria-hidden="true" />
          Explore in Pinpoints
        </a>
      </div>
    );
  else if (loaded)
    list = (
      <>
        <div className={styles.manifest}>
          <div className={styles.columns} aria-hidden="true">
            <span>Trip</span>
            <span>Tracking</span>
            <span>Price · USD</span>
          </div>
          <ul>
            {trips.map((trip) => (
              <Entry
                key={trip.id}
                trip={trip}
                view={tripRow(trip, insights.get(trip.id), now)}
                onMenu={() => setOpen({ kind: "menu", trip })}
              />
            ))}
          </ul>
        </div>
        <p className={compare.hint}>
          Changes are measured from the day before's check. Times are Pacific.
        </p>
      </>
    );

  return (
    <BoardPage
      testId="trips-page"
      chatKey="vacation-tracker-trips-chat-expanded"
      className={styles.wide}
      home
      onChanged={() => void load()}
    >
      <div className={styles.header}>
        <div>
          <h1 className={shared.name}>Trips</h1>
          {loaded && <p className={styles.counts}>{activeText(trips, plan)}</p>}
        </div>
        <div className={styles.tools}>
          {trips.length > 0 && (
            <button
              type="button"
              className={shared.more}
              aria-label="Refresh trips"
              aria-disabled={checking || undefined}
              onClick={() => void refresh(null)}
            >
              <RefreshCw
                size={19}
                className={checking ? "animate-spin" : undefined}
                aria-hidden="true"
              />
            </button>
          )}
          <Link
            href="/trips/settings"
            className={shared.more}
            aria-label="Settings"
          >
            <Settings size={20} aria-hidden="true" />
          </Link>
          {!empty && newTrip}
        </div>
      </div>
      {failed && (
        <div className={shared.notice} role="alert">
          <span>
            {loaded ? (
              <>
                <b>You're offline</b>
                <br />
                Saved prices are still here. Reconnect for the latest checks.
              </>
            ) : (
              failed
            )}
          </span>
          <button
            type="button"
            className={shared.noticeButton}
            onClick={() => void load()}
          >
            Try again
          </button>
        </div>
      )}
      {last && (
        <RowLink
          href="/trips/compare"
          icon={<CalendarDays size={20} />}
          title={last.title}
          about={last.about}
        />
      )}
      {waits && !accepted && (
        <RowLink
          href="/trips/new?pinpoints=1"
          icon={<Pencil size={19} />}
          title="Continue your Pinpoints draft"
          about={previewOf(waits.route, localToday(), placeForAirport, String).title}
        />
      )}
      {loaded && continues && (
        <RowLink
          href={local !== null ? "/trips/new?continue=1" : "/trips/review"}
          icon={<Pencil size={19} />}
          title={`Continue your ${(local === null ? draft && draft.source !== "vpt" : fromPinpoints) ? "Pinpoints " : ""}draft`}
          about={
            local !== null
              ? local
                ? place(local)
                : "Finish your trip"
              : draft
                ? draft.track_flights
                  ? `${place(draft.origin_airport)} → ${place(draft.destination_code)}`
                  : place(draft.destination_code)
                : ""
          }
        />
      )}
      {list}

      {open?.kind === "menu" && (
        <Sheet
          title={open.trip.name}
          opener={menuId(open.trip.id)}
          onClose={() => setOpen(null)}
        >
          <Menu
            trip={open.trip}
            view={tripRow(open.trip, undefined, now)}
            nearby={compareWeeks && offersNearby(open.trip, localToday())}
            onOpen={(kind) => setOpen({ kind, trip: open.trip })}
            onTrack={(on) => void track(open.trip, on)}
            onRefresh={() => {
              setOpen(null);
              void refresh(open.trip);
            }}
            onNearby={() => router.push(`/trips/${open.trip.id}/nearby`)}
          />
        </Sheet>
      )}
      {open?.kind === "alerts" && (
        <AlertsSheet
          trip={open.trip}
          opener={menuId(open.trip.id)}
          onSaved={() => {
            setOpen(null);
            void load();
          }}
          onClose={() => setOpen(null)}
        />
      )}
      {open?.kind === "bill" && (
        <Sheet
          title="Price breakdown"
          opener={menuId(open.trip.id)}
          onClose={() => setOpen(null)}
        >
          <Bill trip={open.trip} />
        </Sheet>
      )}
      {open?.kind === "rename" && (
        <Sheet
          title="Rename trip"
          opener={menuId(open.trip.id)}
          onClose={() => setOpen(null)}
        >
          <RenameSheet
            name={open.trip.name}
            onSave={(name) => rename(open.trip, name)}
          />
        </Sheet>
      )}
      {open?.kind === "delete" && (
        <Sheet
          title="Delete this trip?"
          opener={menuId(open.trip.id)}
          onClose={() => setOpen(null)}
        >
          <p>
            This permanently deletes {open.trip.name} and all its price history.
          </p>
          <button
            type="button"
            className={`${shared.save} ${shared.delete}`}
            onClick={() => void remove(open.trip)}
          >
            Delete trip
          </button>
          <button
            type="button"
            className={shared.menuItem}
            onClick={() => setOpen(null)}
          >
            Cancel
          </button>
        </Sheet>
      )}
      {open?.kind === "full" && (
        <CapacitySheet
          opener={menuId(open.trip.id)}
          why={open.why}
          onPause={(pause) => track(open.trip, true, pause)}
          onClose={() => setOpen(null)}
        />
      )}
    </BoardPage>
  );
}

function RowLink({
  href,
  icon,
  title,
  about,
}: Readonly<{ href: string; icon: ReactNode; title: string; about: string }>) {
  return (
    <Link href={href} className={styles.rowLink}>
      <span aria-hidden="true">{icon}</span>
      <span>
        <b>{title}</b>
        <small>{about}</small>
      </span>
      <ChevronRight size={18} aria-hidden="true" />
    </Link>
  );
}

function Entry({
  trip,
  view,
  onMenu,
}: Readonly<{ trip: TripResponse; view: TripRowView; onMenu: () => void }>) {
  return (
    <li className={styles.entry} data-testid="trip-entry">
      <Link href={`/trips/${trip.id}`} className={styles.open}>
        <span className={styles.dest}>
          <span className={styles.datebox} aria-hidden="true">
            <small>{view.month}</small>
            {view.day}
          </span>
          <span>
            <strong>{view.name}</strong>
            <small>{view.route}</small>
          </span>
        </span>
        <span className={styles.timing}>
          <b className={styles[view.tone]}>{view.status}</b>
          <small>{view.schedule}</small>
        </span>
        <span className={styles.quote}>
          <span>
            {view.change && (
              <span
                className={`${styles.badge} ${view.change.up ? styles.up : ""}`}
              >
                <span aria-hidden="true">{view.change.text}</span>
                <span className="sr-only">{view.change.spoken}</span>
              </span>
            )}
            <b>{view.price}</b>
          </span>
          <small>{view.about}</small>
        </span>
      </Link>
      <button
        type="button"
        id={menuId(trip.id)}
        className={styles.dots}
        aria-haspopup="dialog"
        aria-label={`Actions for ${view.name}, ${tripDays(trip)}`}
        onClick={onMenu}
      >
        <Ellipsis size={22} aria-hidden="true" />
      </button>
    </li>
  );
}

function MenuRow({
  icon,
  label,
  about,
  danger = false,
  onPress,
}: Readonly<{
  icon?: ReactNode;
  label: string;
  about?: string;
  danger?: boolean;
  onPress: () => void;
}>) {
  return (
    <button
      type="button"
      className={`${styles.menuRow} ${danger ? styles.danger : ""}`}
      onClick={onPress}
    >
      {icon && <span aria-hidden="true">{icon}</span>}
      <span>
        <b>{label}</b>
        {about && <small>{about}</small>}
      </span>
      <ChevronRight size={18} aria-hidden="true" />
    </button>
  );
}

function Menu({
  trip,
  view,
  nearby,
  onOpen,
  onTrack,
  onRefresh,
  onNearby,
}: Readonly<{
  trip: TripResponse;
  view: TripRowView;
  nearby: boolean;
  onOpen: (kind: "alerts" | "bill" | "rename" | "delete") => void;
  onTrack: (on: boolean) => void;
  onRefresh: () => void;
  onNearby: () => void;
}>) {
  const paused = trip.status === "paused";
  const live = !view.done && trip.status !== "expired";
  const target = Number(trip.alert?.threshold_value ?? 0);
  const alert =
    remainingAlert(trip, trackingOf(trip.status)) ??
    (!trip.alert
      ? "Off"
      : target > 0
        ? `Trip budget ${formatMoney(target)}`
        : "Any price drop");
  return (
    <>
      <div className={compare.intro}>
        <strong>
          {tripRoute(trip)} · {tripDays(trip)}
        </strong>
        <small>
          {trip.last_refreshed
            ? `Last checked ${pacificTime(trip.last_refreshed)}`
            : "No successful check yet"}
          {trip.receipt?.next_check_at && ` · ${view.schedule}`}
        </small>
      </div>
      {live && (
        <>
          <MenuRow
            icon={<Bell size={20} />}
            label="Price alerts"
            about={alert}
            onPress={() => onOpen("alerts")}
          />
          <MenuRow
            icon={<Clock size={20} />}
            label={paused ? "Resume tracking" : "Pause tracking"}
            about={paused ? "Uses one active trip" : "Keep prices and history"}
            onPress={() => onTrack(paused)}
          />
        </>
      )}
      {live && !paused && (
        <MenuRow
          icon={<RefreshCw size={20} />}
          label="Check again"
          about="Refresh this trip"
          onPress={onRefresh}
        />
      )}
      {nearby && (
        <MenuRow
          icon={<CalendarDays size={20} />}
          label="Compare nearby dates"
          about="See the cost before comparing"
          onPress={onNearby}
        />
      )}
      {!view.missing && (
        <MenuRow label="Price breakdown" onPress={() => onOpen("bill")} />
      )}
      <MenuRow label="Rename trip" onPress={() => onOpen("rename")} />
      <MenuRow label="Delete trip" danger onPress={() => onOpen("delete")} />
    </>
  );
}

function Bill({ trip }: Readonly<{ trip: TripResponse }>) {
  const purchases = trip.purchases ?? [];
  const bought = (kind: string) => purchases.some((each) => each.kind === kind);
  const sides = {
    trackFlights: trip.track_flights && !bought("flight"),
    trackHotels: trip.track_hotels && !bought("hotel"),
  };
  const prices = {
    flight: sides.trackFlights ? number(trip.current_flight_price) : null,
    hotel: sides.trackHotels ? number(trip.current_hotel_price) : null,
    total: number(trip.receipt?.tracked_total) ?? number(trip.total_price),
  };
  const lines: BillLine[] = [
    ...(sides.trackFlights ? [{ label: "Flights", amount: prices.flight }] : []),
    ...(sides.trackHotels ? [{ label: "Hotel", amount: prices.hotel }] : []),
  ];
  const all = nothingLeftToTrack(trip);
  const held = alertPrices(prices, sides);
  const tracking = trackingOf(trip.status);
  const cents = centsShown(trip.alert, held, tracking, sides);
  return (
    <BillSheet
      about={`${trip.name} · ${tripDays(trip)}`}
      lines={lines}
      paid={purchases.map(({ kind, price }) => ({
        label: kind === "flight" ? "Flights · Paid" : "Hotel · Paid",
        amount: formatMoney(price),
      }))}
      paidNote={paymentsNote(trip, all)}
      total={all ? null : prices.total}
      cents={cents.total || cents.flight || cents.hotel}
      follows={alertFollows(trip.alert, held, tracking)}
      extras={(trip.receipt?.extra_costs ?? []).map(({ label, amount }) => ({
        label,
        amount: Number(amount),
      }))}
      estimate={number(trip.receipt?.estimated_total)}
    />
  );
}
