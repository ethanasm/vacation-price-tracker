"use client";

import { BedDouble, CalendarDays, Pencil, Plane } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";
import { toast } from "sonner";
import compare from "@/components/compare/compare.module.css";
import { localToday } from "@/components/compare/search-sheet";
import { problemText } from "@/components/compare/use-comparison";
import { BoardPage } from "@/components/trip-detail/board-page";
import { FlightPicker, HotelPicker } from "@/components/trip-detail/compare-picker";
import { FlightGroups, HotelGroup } from "@/components/trip-detail/itinerary";
import { Flaps } from "@/components/trip-detail/price-board";
import { Sheet } from "@/components/trip-detail/sheets";
import shared from "@/components/trip-detail/trip-detail.module.css";
import { useAuth } from "@/context/AuthContext";
import { api, type ApiHotelOffer, ApiError, type TripResponse } from "@/lib/api";
import { partyText } from "@/lib/compare";
import { formatPrice, formatShortDate } from "@/lib/format";
import { withHotelPick } from "@/lib/hotel-pick";
import { withPick } from "@/lib/leg-board";
import {
  droppedText,
  expiryText,
  formOf,
  type LostPick,
  pauseProblem,
  tripPayload,
} from "@/lib/new-trip";
import { readReview } from "@/lib/review";
import { errorMessage, logClientEvent } from "@/lib/telemetry";
import { dateSpan } from "@/lib/trip-board";
import { saveForm } from "@/lib/trip-form-store";
import { placeForAirport } from "@/lib/trip-suggestions";
import { CapacitySheet } from "./capacity-sheet";
import styles from "./journeys.module.css";
import { Line } from "./new-trip-page";
import { useDraft } from "./use-draft";

const TRACK = "track-trip";
type Open =
  | { kind: "flight"; legId: string; opener: string }
  | { kind: "hotel"; opener: string }
  | { kind: "full"; why: string }
  | { kind: "unsaved"; why: string };

/** A trip's prices and choices, before it is tracked. */
export function ReviewPage() {
  const router = useRouter();
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const { ready, failed, offline, draft, detail, running, ...act } = useDraft();
  const [open, setOpen] = useState<Open | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const tripId = draft?.trip_id ?? null;

  const review = detail && readReview(detail);
  const trip = detail?.trip;
  const ended = ready && !failed && !draft && act.expired && detail !== null;
  const gone = ready && !failed && !draft && !ended;
  const dropped = draft?.dropped_picks ?? [];
  /** Choosing what is there already is an answer too. */
  const isAsked = (legId: string | null) =>
    dropped.some(({ leg_id }) => leg_id === legId);

  const pickFlight = async (legId: string, key: string | null) => {
    if (!tripId) return;
    setBusy(legId);
    const wrong = await act.change(
      () => api.trips.pickFlight(tripId, legId, key),
      (now) => ({ ...now, trip: withPick(now.trip, legId, key) }),
      legId,
    );
    setBusy(null);
    if (wrong) toast.error(wrong);
  };
  const group = async (legId: string, separate: boolean) => {
    if (!tripId) return;
    setBusy(legId);
    const wrong = await act.change(() =>
      api.trips.setLegGrouping(tripId, legId, separate),
    );
    setBusy(null);
    if (wrong) toast.error(wrong);
  };
  const pickHotel = async (hotel: ApiHotelOffer | null) => {
    if (!tripId || (hotel && !hotel.stable_key)) return;
    const pick = hotel?.stable_key
      ? { key: hotel.stable_key, name: hotel.name }
      : null;
    setBusy("hotel");
    const wrong = await act.change(
      () => api.trips.pickHotel(tripId, pick?.key ?? null),
      (now) => withHotelPick(now, pick),
      null,
    );
    setBusy(null);
    if (wrong) toast.error(wrong);
  };
  const takeCheapest = (lost: LostPick) =>
    lost.kind === "hotel"
      ? pickHotel(null)
      : pickFlight(lost.legId as string, null);
  const form0 = () =>
    formOf(trip as NonNullable<typeof trip>, localToday(), placeForAirport, draft?.name);
  const checkInOn = async (day: string) => {
    if (!tripId || !trip) return;
    setBusy("hotel");
    const form = { ...form0(), checkIn: day };
    const wrong = await act.revise(tripPayload(form, placeForAirport));
    setBusy(null);
    if (wrong) toast.error(wrong);
  };
  const useCheapest = async () => {
    setBusy("check");
    const wrong = await act.useCheapest();
    setBusy(null);
    if (wrong) toast.error(wrong);
  };
  const recheck = async () => {
    setBusy("check");
    const wrong = await act.recheck();
    setBusy(null);
    if (wrong) toast.error(wrong);
  };

  /** Resolves to what went wrong. Nothing is paused unless this trip is tracked with it. */
  const track = async (pause: TripResponse | null): Promise<string | null> => {
    if (!tripId || !userId) return null;
    setSaving(true);
    try {
      const done = await api.drafts.track(tripId, pause?.id);
      saveForm(userId, null);
      toast.success(
        done.paused
          ? `Tracking ${done.name}. ${done.paused.name} is paused.`
          : `Tracking ${done.name}`,
      );
      router.replace(`/trips/${done.trip_id}`);
      return null;
    } catch (error) {
      setSaving(false);
      logClientEvent("draft.track.failed", {
        message: errorMessage(error),
        level: "warn",
        context: {
          status: error instanceof ApiError ? error.status : undefined,
        },
      });
      const status = error instanceof ApiError ? error.status : null;
      if (status === 404 || status === 410) {
        setOpen(null);
        // Past its end, nothing was saved. Without a draft, another device may have tracked it and paused a trip.
        if (pause && status === 410)
          toast.info(`${pause.name} is still tracked.`);
        act.end(status === 410);
        return null;
      }
      if (error instanceof ApiError && error.pausingHelps && !pause) {
        setOpen({ kind: "full", why: problemText(error) });
        return null;
      }
      if (pause) return pauseProblem(problemText(error), pause.name, status);
      setOpen({ kind: "unsaved", why: problemText(error) });
      return null;
    }
  };

  /** A save without an answer may have gone through: look again. */
  const closeAfterSave = () => {
    setOpen(null);
    void act.reload();
  };

  const edit = (
    <Link href="/trips/new?draft=1" id="edit-trip" className={compare.edit}>
      <Pencil size={15} aria-hidden="true" />
      Edit trip
    </Link>
  );
  const again = () => {
    if (!trip || !userId) return;
    saveForm(userId, { form: form0(), draftId: trip.id });
    router.push("/trips/new?continue=1");
  };

  let body: ReactNode = null;
  if (!ready) body = <p className={compare.hint}>Loading your trip…</p>;
  else if (failed)
    body = (
      <div className={shared.notice} role="alert">
        <span>{failed}</span>
        <button
          type="button"
          className={shared.noticeButton}
          onClick={() => void act.reload()}
        >
          Try again
        </button>
      </div>
    );
  else if (gone)
    body = (
      <div className={styles.empty}>
        <h2>No trip to review</h2>
        <p>It was saved, discarded or ended. Your trips list shows what is tracked.</p>
        <Link href="/trips/new" className={compare.yellow}>
          New trip
        </Link>
        <Link href="/trips" className={styles.textLink}>
          Back to trips
        </Link>
      </div>
    );
  else if (ended)
    body = (
      <div className={styles.empty} role="alert">
        <h2>This review ended</h2>
        <p>
          Prices are held for review for a limited time. Nothing was saved or
          paused. Your dates and settings can be used again.
        </p>
        <button type="button" className={compare.yellow} onClick={again}>
          Check prices again
        </button>
        <Link href="/trips" className={styles.textLink}>
          Back to trips
        </Link>
      </div>
    );
  else if (draft && trip && review) {
    const first = draft.check === "running" && detail.price_history.length === 0;
    const broken = draft.check === "failed" || draft.check === "not_started";
    const lost = review.lost;
    const lands = review.landsAfterCheckIn;
    const settled =
      !running &&
      !act.loading &&
      !broken &&
      lost.length === 0 &&
      dropped.length === 0;
    const covers = [review.flies && "Flights", review.stays && "Hotel"];
    const note = user?.email_notifications_enabled
      ? "We'll email you about price drops."
      : user?.push_notifications_enabled
        ? "Push alerts are on."
        : "Notifications are off.";
    body = (
      <>
        {offline && (
          <p className={shared.notice} role="status">
            Can't get the latest prices right now. This page catches up by
            itself.
          </p>
        )}
        {broken && (
          <div className={shared.notice} role="alert">
            <span>
              <b>Prices unavailable</b>
              <br />
              Your trip is saved as a draft.
            </span>
            <button
              type="button"
              className={shared.noticeButton}
              disabled={busy === "check"}
              onClick={() => void recheck()}
            >
              Try again
            </button>
          </div>
        )}
        {dropped.length > 0 && (
          <div className={shared.notice} role="alert">
            <span>{droppedText(dropped).text}</span>
            <button
              type="button"
              className={shared.noticeButton}
              disabled={busy !== null}
              onClick={() => void useCheapest()}
            >
              {droppedText(dropped).action}
            </button>
          </div>
        )}
        {!running &&
          lost.map((pick) => (
            <div
              key={pick.legId ?? "hotel"}
              className={shared.notice}
              role="alert"
            >
              <span>
                {pick.text} Choose another below, or use the cheapest.
              </span>
              <button
                type="button"
                className={shared.noticeButton}
                disabled={busy !== null}
                onClick={() => void takeCheapest(pick)}
              >
                Use the cheapest
              </button>
            </div>
          ))}
        {!running && lands && (
          <div className={shared.notice}>
            <span>
              Your flight lands {formatShortDate(lands)}, but the hotel starts{" "}
              {formatShortDate(review.stay?.from ?? lands)}.
            </span>
            <button
              type="button"
              className={shared.noticeButton}
              disabled={busy !== null}
              onClick={() => void checkInOn(lands)}
            >
              Check in {formatShortDate(lands)}
            </button>
          </div>
        )}
        <div className={styles.journey}>
          <aside>
            <section
              className={styles.card}
              aria-label="Trip price"
              data-testid="review-board"
            >
              <span className={shared.kicker}>
                Total · {partyText(trip.adults ?? 1)} · USD
              </span>
              <span
                className={`${shared.amount} ${review.total === null ? shared.pending : ""}`}
                data-testid="trip-total"
              >
                {review.total === null ? (
                  running ? "Checking…" : "No total"
                ) : (
                  <>
                    <span className="sr-only">{formatPrice(review.total)}</span>
                    <span aria-hidden="true" className={shared.dollar}>
                      $
                    </span>
                    <span aria-hidden="true" style={{ display: "contents" }}>
                      <Flaps text={formatPrice(review.total).slice(1)} />
                    </span>
                  </>
                )}
              </span>
              <p role="status" className={styles.why}>
                {first
                  ? "Finding flights and hotels. This usually takes under a minute."
                  : (review.why ??
                    (review.total !== null && (
                      <span className="sr-only">
                        Trip price {formatPrice(review.total)}
                      </span>
                    )))}
              </p>
              <div className={styles.lines}>
                {covers[0] && (
                  <Line icon={<Plane size={18} />} label="Flights">
                    {review.flight === null || review.checking
                      ? "—"
                      : formatPrice(review.flight)}
                  </Line>
                )}
                {covers[1] && (
                  <Line icon={<BedDouble size={18} />} label="Hotel">
                    {review.hotel === null ? "—" : formatPrice(review.hotel)}
                  </Line>
                )}
              </div>
              <button
                type="button"
                id={TRACK}
                className={`${compare.yellow} ${compare.fill}`}
                aria-disabled={!settled || saving || undefined}
                onClick={() => settled && !saving && void track(null)}
              >
                {saving ? "Saving…" : `Track ${draft.name}`}
              </button>
            </section>
            <p className={compare.hint}>
              Uses one active trip. {note} You can adjust alerts after saving.{" "}
              {expiryText(draft.expires_at, new Date())}
            </p>
          </aside>
          <div>
            {review.flies && !first && (
              <FlightGroups
                legs={trip.legs ?? []}
                tickets={trip.tickets ?? []}
                move={null}
                since={null}
                busyLegId={busy !== "hotel" && busy !== "check" ? busy : null}
                onCompare={(legId, opener) =>
                  setOpen({ kind: "flight", legId, opener })
                }
                onGrouping={(legId, separate) => void group(legId, separate)}
                onRetry={() => void recheck()}
              />
            )}
            {review.stays && !first && (
              <HotelGroup
                hotel={review.chosen}
                pickedName={trip.picked_hotel?.name ?? null}
                picked={Boolean(trip.picked_hotel)}
                count={review.hotels.length}
                price={review.hotel}
                nights={review.nights}
                stay={review.stay}
                move={null}
                since={null}
                checking={review.hotelChecking}
                saving={busy === "hotel"}
                isRemoving={false}
                onCompare={(opener) => setOpen({ kind: "hotel", opener })}
                onRemove={null}
              />
            )}
            {first && <div className={styles.skeleton} aria-hidden="true" />}
          </div>
        </div>
      </>
    );
  }

  const legs = trip?.legs ?? [];
  const leg =
    open?.kind === "flight"
      ? legs.find(({ id }) => id === open.legId)
      : undefined;
  const ticket = trip?.tickets?.find(({ id }) => id === leg?.ticket_id);
  const firstLeg = legs.find(({ id }) => id === (ticket?.leg_ids ?? [])[0]);

  return (
    <BoardPage
      testId="review-trip"
      chatKey="vacation-tracker-review-chat-expanded"
      className={`${compare.shell} ${styles.wide}`}
    >
      <div className={compare.title}>
        <div>
          <h1 className={shared.name}>Review prices</h1>
          {trip && draft && (
            <p className={compare.meta}>
              <span>{draft.name}</span>
              <span>
                <CalendarDays size={17} aria-hidden="true" />
                {dateSpan(trip.depart_date, trip.return_date)}
              </span>
              <span>{partyText(trip.adults ?? 1)}</span>
            </p>
          )}
        </div>
        {draft && !failed && edit}
      </div>
      {body}
      {leg && ticket && open?.kind === "flight" && (
        <FlightPicker
          leg={leg}
          ticket={ticket}
          adults={trip?.adults ?? 1}
          outboundLabel={
            firstLeg && firstLeg.id !== leg.id
              ? (firstLeg.picked_label ?? null)
              : null
          }
          busy={busy !== null}
          opener={open.opener}
          onPick={(key) => {
            setOpen(null);
            if (key !== (leg.picked_key ?? null) || isAsked(leg.id)) void pickFlight(leg.id, key);
          }}
          onClose={() => setOpen(null)}
        />
      )}
      {open?.kind === "hotel" && trip && review && (
        <HotelPicker
          hotels={review.hotels}
          city={trip.hotel_prefs?.city ?? null}
          nights={review.nights}
          stay={review.stay}
          pickedKey={trip.picked_hotel?.key ?? null}
          pickedName={trip.picked_hotel?.name ?? null}
          busy={busy !== null}
          opener={open.opener}
          onPick={(hotel) => {
            setOpen(null);
            if (
              (hotel?.stable_key ?? null) !== (trip.picked_hotel?.key ?? null) ||
              isAsked(null)
            )
              void pickHotel(hotel);
          }}
          onClose={() => setOpen(null)}
        />
      )}
      {open?.kind === "full" && (
        <CapacitySheet
          opener={TRACK}
          why={open.why}
          onPause={track}
          onClose={closeAfterSave}
        />
      )}
      {open?.kind === "unsaved" && (
        <Sheet title="Couldn't save" opener={TRACK} onClose={closeAfterSave}>
          <p role="alert">{open.why}</p>
          <p>Your choices are still here.</p>
          <button
            type="button"
            className={`${compare.yellow} ${compare.fill}`}
            onClick={() => {
              setOpen(null);
              void track(null);
            }}
          >
            Retry save
          </button>
        </Sheet>
      )}
    </BoardPage>
  );
}
