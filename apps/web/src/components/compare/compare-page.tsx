"use client";

import {
  ArrowRight,
  CalendarDays,
  ChevronLeft,
  MessageSquare,
  Pencil,
  Plane,
  Users,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ChatPanelWithForms } from "@/components/chat/chat-panel-with-forms";
import { useChatExpanded } from "@/components/dashboard/chat-toggle";
import { BoardHeader } from "@/components/trip-detail/board-header";
import shared from "@/components/trip-detail/trip-detail.module.css";
import { api, ApiError } from "@/lib/api";
import { ChatProvider } from "@/lib/chat-provider";
import {
  allowanceText,
  bestDays,
  type Comparison,
  type DayView,
  dayViews,
  firstChoice,
  outcomeText,
  partyText,
  savingText,
  weekName,
} from "@/lib/compare";
import { formatPrice } from "@/lib/format";
import { errorMessage, logClientEvent } from "@/lib/telemetry";
import { daySpan } from "@/lib/trip-board";
import { placeForAirport } from "@/lib/trip-suggestions";
import { DepartureCalendar } from "./calendar";
import { CapacitySheet, DetailsSheet, LimitsSheet } from "./info-sheets";
import { NearbySheet, SearchSheet } from "./search-sheet";
import { problemText, useComparison } from "./use-comparison";
import { TopOptions, WeekCard } from "./week-card";
import styles from "./compare.module.css";

type Open = "search" | "details" | "limits" | { full: string } | null;

/** The page's yellow header, its phone tabs and the assistant. */
function Frame({ children }: Readonly<{ children: ReactNode }>) {
  const chat = useChatExpanded(false, "vacation-tracker-compare-chat-expanded");
  return (
    <div className={shared.page} data-scroll="page" data-testid="compare-page">
      <BoardHeader chat={{ open: chat.isExpanded, toggle: chat.setExpanded }} />
      <div className={`${shared.shell} ${styles.shell}`}>{children}</div>
      <nav className={shared.tabs} aria-label="Trips and chat">
        <Link
          href="/trips"
          className={`${shared.tab} ${chat.isExpanded ? "" : shared.tabOn}`}
          aria-current={chat.isExpanded ? undefined : "page"}
        >
          <Plane size={20} aria-hidden="true" />
          Trips
        </Link>
        <button
          type="button"
          className={`${shared.tab} ${chat.isExpanded ? shared.tabOn : ""}`}
          aria-expanded={chat.isExpanded}
          onClick={chat.toggle}
        >
          <MessageSquare size={19} aria-hidden="true" />
          Chat
        </button>
      </nav>
      {chat.isHydrated && (
        <div
          className={shared.chat}
          style={{ display: chat.isExpanded ? undefined : "none" }}
        >
          <ChatProvider
            api={`${process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000"}/v1/chat/messages`}
          >
            <ChatPanelWithForms
              onClose={() => chat.setExpanded(false)}
              onTripCreated={() => {}}
            />
          </ChatProvider>
        </div>
      )}
    </div>
  );
}

/**
 * The Best Week Finder, or a trip's Nearby Dates when it has a `tripId`. It opens on
 * the last comparison: one goes on by itself on the server, so leaving loses nothing.
 */
export function ComparePage({
  tripId = null,
}: Readonly<{ tripId?: string | null }>) {
  const router = useRouter();
  const { ready, failed, offline, nearby, comparison, show, reload } =
    useComparison(tripId);
  const [open, setOpen] = useState<Open>(null);
  const [picked, setPicked] = useState<{ id: string; depart: string } | null>(
    null,
  );
  const [tracking, setTracking] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [news, setNews] = useState("");
  const asked = useRef(false);

  // Nothing to show yet: start with the question.
  const empty = ready && !failed && !comparison;
  useEffect(() => {
    if (!empty || asked.current) return;
    asked.current = true;
    setOpen("search");
  }, [empty]);

  const running = comparison?.status === "running";
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && comparison && !running) {
      const count = bestDays(dayViews(comparison), false).length;
      setNews(`${count} ${count === 1 ? "option" : "options"} verified.`);
    }
    wasRunning.current = running;
  }, [comparison, running]);

  const title = tripId ? "Nearby dates" : "Best Week Finder";
  const change = tripId ? "Change dates" : "Edit search";
  const search = comparison?.search ?? nearby?.search ?? null;
  const place = search
    ? (placeForAirport(search.destination) ?? search.destination)
    : "";
  const days = comparison ? dayViews(comparison, nearby) : [];
  const chosen =
    picked?.id === comparison?.id
      ? days.find(({ depart }) => depart === picked?.depart)
      : null;
  const day = chosen ?? firstChoice(days, running);
  const [best] = bestDays(days, false);
  const allowance = allowanceText(comparison?.comparisons);

  const pick = (depart: string) => {
    if (!comparison) return;
    setPicked({ id: comparison.id, depart });
    setRefused(null);
  };
  const started = (next: Comparison) => {
    setOpen(null);
    setPicked(null);
    setRefused(null);
    setNews(
      next.status === "running"
        ? "Comparing dates."
        : "Recent results. No comparison used.",
    );
    show(next);
  };
  const track = async (wanted: DayView) => {
    if (!comparison || tracking) return;
    setTracking(true);
    setRefused(null);
    try {
      const { trip_id } = await api.comparisons.track(comparison.id, {
        depart: wanted.depart,
        name: weekName(place, wanted),
        notification_prefs: {
          threshold_type: "trip_total",
          threshold_value: 0,
          notify_without_threshold: true,
          email_enabled: true,
        },
      });
      router.push(`/trips/${trip_id}`);
    } catch (error) {
      setTracking(false);
      if (error instanceof ApiError && error.pausingHelps)
        setOpen({ full: problemText(error) });
      else setRefused(problemText(error));
      logClientEvent("compare.track.failed", {
        message: errorMessage(error),
        level: "warn",
        context: {
          status: error instanceof ApiError ? error.status : undefined,
        },
      });
    }
  };

  const edit = (
    <button
      type="button"
      id="edit-search"
      className={styles.edit}
      onClick={() => setOpen("search")}
    >
      <Pencil size={15} aria-hidden="true" />
      {change}
    </button>
  );
  const next =
    running || day?.state === "original" ? null : best ? (
      <button
        type="button"
        className={`${styles.yellow} ${styles.fill}`}
        onClick={() => pick(best.depart)}
      >
        Back to best verified dates
      </button>
    ) : (
      <button
        type="button"
        id="change-dates"
        className={`${styles.yellow} ${styles.fill}`}
        onClick={() => setOpen("search")}
      >
        Change dates
      </button>
    );

  let body: ReactNode = null;
  if (!ready)
    body = <p className={styles.hint}>Loading your last comparison…</p>;
  else if (failed && !comparison)
    body = (
      <div className={shared.notice} role="alert">
        <span>{failed}</span>
        <button
          type="button"
          className={shared.noticeButton}
          onClick={() => void reload()}
        >
          Try again
        </button>
      </div>
    );
  else if (comparison && day)
    body = (
      <>
        {offline && (
          <p className={shared.notice} role="status">
            Can't get the latest prices right now. The comparison goes on, and
            this page catches up by itself.
          </p>
        )}
        {refused && (
          <p className={shared.notice} role="alert">
            {refused}
          </p>
        )}
        <div className={styles.finder}>
          <div className={styles.summary}>
            <WeekCard
              day={day}
              search={comparison.search}
              running={running}
              saving={savingText(day, nearby?.tracked ?? null)}
              savedTrip={
                comparison.trips[day.depart] ??
                (nearby && nearby.depart === day.depart ? nearby.trip_id : null)
              }
              tracking={tracking}
              action={next}
              onDetails={() => setOpen("details")}
              onTrack={() => void track(day)}
            />
            <TopOptions
              days={days}
              running={running}
              outcome={outcomeText(comparison)}
              selected={day.depart}
              onPick={pick}
            />
          </div>
          <div className={styles.side}>
            <DepartureCalendar
              days={days}
              search={comparison.search}
              selected={day.depart}
              onPick={pick}
            />
            <div className={styles.allowance}>
              <span>{allowance}</span>
              <button
                type="button"
                id="open-limits"
                className={styles.link}
                onClick={() => setOpen("limits")}
              >
                How it works
              </button>
            </div>
          </div>
        </div>
      </>
    );
  else if (!failed)
    body = (
      <p className={styles.hint}>
        {tripId
          ? "See what the same trip costs on the days around it."
          : "Give a window of departure days, and we'll find the cheapest ones and verify their prices."}
      </p>
    );

  return (
    <Frame>
      <div className={styles.title}>
        <div>
          <h1 className={shared.name}>{title}</h1>
          {search && (
            <p className={styles.meta}>
              <span>
                {search.origin} <ArrowRight size={17} aria-label="to" /> {place}
              </span>
              <span>
                <Users size={18} aria-hidden="true" />
                {partyText(search.adults)}
              </span>
              <span>
                <CalendarDays size={17} aria-hidden="true" />
                {search.nights} nights away
              </span>
            </p>
          )}
        </div>
        {ready && !failed && edit}
      </div>
      {tripId && (
        <div className={styles.baseline}>
          <Link href={`/trips/${tripId}`} className={styles.link}>
            <ChevronLeft size={18} aria-hidden="true" />
            Original trip
          </Link>
          {nearby && (
            <span>
              {daySpan(nearby.depart, nearby.back)}
              {nearby.tracked &&
                ` · ${formatPrice(nearby.tracked.total)} tracked`}
            </span>
          )}
        </div>
      )}
      {body}
      <p className="sr-only" role="status">
        {news}
      </p>

      {open === "search" && !tripId && (
        <SearchSheet
          before={comparison?.search ?? null}
          opener="edit-search"
          onStarted={started}
          onClose={() => setOpen(null)}
        />
      )}
      {open === "search" && nearby && (
        <NearbySheet
          start={nearby}
          last={comparison?.search ?? null}
          opener="edit-search"
          onStarted={started}
          onClose={() => setOpen(null)}
        />
      )}
      {open === "details" && comparison && day?.week && (
        <DetailsSheet
          place={place}
          day={day}
          week={day.week}
          search={comparison.search}
          onClose={() => setOpen(null)}
        />
      )}
      {open === "limits" && comparison && (
        <LimitsSheet
          left={comparison.comparisons}
          onClose={() => setOpen(null)}
        />
      )}
      {open !== null && typeof open === "object" && day && (
        <CapacitySheet
          reason={open.full}
          onPaused={() => {
            setOpen(null);
            void track(day);
          }}
          onClose={() => setOpen(null)}
        />
      )}
    </Frame>
  );
}
