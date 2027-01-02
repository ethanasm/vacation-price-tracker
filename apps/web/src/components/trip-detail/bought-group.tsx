"use client";

import {
  ArrowRight,
  BedDouble,
  Check,
  ChevronRight,
  Plane,
} from "lucide-react";
import type { Purchase, PurchaseKind, TripDetail } from "@/lib/api";
import { sideFacts, soldName } from "@/lib/bought";
import { channelWords, deadlineLines, NO_CHANNEL } from "@/lib/cancellation";
import { formatShortDate } from "@/lib/format";
import { BOUGHT_COPY, boughtChip, formatMoney } from "@/lib/purchases";
import { Group } from "./itinerary";
import { DEADLINE_BUTTON_ID, purchaseButtonId } from "./purchase-sheet";
import styles from "./purchases.module.css";
import shared from "./trip-detail.module.css";
import { useNow } from "./use-now";

/** Under a side that is still tracked: say it was bought. */
export function MarkBoughtLink({
  kind,
  onPress,
}: Readonly<{ kind: PurchaseKind; onPress: () => void }>) {
  return (
    <button
      type="button"
      id={purchaseButtonId(kind)}
      className={`${shared.quiet} ${styles.open}`}
      aria-haspopup="dialog"
      onClick={onPress}
    >
      {BOUGHT_COPY[kind].open}
      <ChevronRight size={17} aria-hidden="true" />
    </button>
  );
}

/** A bought side in the itinerary: its receipt, and for a hotel until when it can be cancelled. */
export function BoughtGroup({
  trip,
  purchase,
  deadlines,
  onUndo,
  onDeadline,
}: Readonly<{
  trip: TripDetail;
  purchase: Purchase;
  /** Whether a new deadline can be saved. One already saved shows either way. */
  deadlines: boolean;
  onUndo: () => void;
  onDeadline: () => void;
}>) {
  const now = useNow();
  const hotel = purchase.kind === "hotel";
  const legs = hotel ? [] : (trip.legs ?? []);
  const roundTrip = trip.is_round_trip && legs.length <= 2;
  const flights = roundTrip ? "Round-trip flights" : "Flights";
  const title = hotel ? "Hotel" : flights;
  const saved = hotel ? (trip.hotel_cancellation ?? null) : null;
  const lines = saved && deadlineLines(saved, now);
  const unreachable =
    saved?.remind &&
    saved.reminders.some((each) => each.status === "pending") &&
    channelWords(trip.reminder_channels) === null;
  return (
    <Group
      title={title}
      icon={hotel ? <BedDouble /> : <Plane />}
      price={null}
      paid={formatMoney(purchase.price)}
    >
      <div className={styles.bought} data-testid={`bought-${purchase.kind}`}>
        {legs.map((leg) => (
          <p key={leg.id} className={styles.what}>
            {leg.origin}
            <ArrowRight size={17} aria-hidden="true" />
            <span className="sr-only"> to </span>
            {leg.destination} · {formatShortDate(leg.depart_date)}
          </p>
        ))}
        {legs.length === 0 && (
          <p className={styles.what}>
            {soldName(purchase.kind, purchase.label)}
          </p>
        )}
        <p className={styles.facts}>
          {legs.length > 0
            ? soldName("flight", purchase.label)
            : sideFacts(trip, purchase.kind)}
        </p>
        <div className={styles.receipt}>
          <span className={styles.chip}>
            <Check size={17} aria-hidden="true" strokeWidth={2.6} />
            {boughtChip(purchase)}
          </span>
          <button
            type="button"
            id={purchaseButtonId(purchase.kind)}
            className={`${shared.quiet} ${styles.undo}`}
            aria-haspopup="dialog"
            aria-label={`Undo ${hotel ? "hotel" : "flights"} purchase`}
            onClick={onUndo}
          >
            Undo
          </button>
        </div>
        {hotel && (lines || deadlines) && (
          <div className={styles.deadline} data-testid="cancellation-deadline">
            {lines && (
              <>
                <b>{lines.headline}</b>
                <p className={styles.facts}>{lines.detail}</p>
                {unreachable && <p className={shared.warn}>{NO_CHANNEL}</p>}
              </>
            )}
            <button
              type="button"
              id={DEADLINE_BUTTON_ID}
              className={shared.quiet}
              aria-haspopup="dialog"
              onClick={onDeadline}
            >
              {lines
                ? "Edit deadline & reminders"
                : "Add cancellation deadline"}
            </button>
          </div>
        )}
      </div>
    </Group>
  );
}
