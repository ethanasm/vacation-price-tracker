"use client";

import { useRouter } from "next/navigation";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import compare from "@/components/compare/compare.module.css";
import { localToday } from "@/components/compare/search-sheet";
import { problemText } from "@/components/compare/use-comparison";
import { BoardPage } from "@/components/trip-detail/board-page";
import { Sheet } from "@/components/trip-detail/sheets";
import { useAuth } from "@/context/AuthContext";
import { api, ApiError } from "@/lib/api";
import type { TripDraft } from "@/lib/new-trip";
import { type Ended, endedWith, formFromRoute, PINPOINTS_URL, stillWaiting, type Waiting } from "@/lib/pinpoints";
import { keepRoute, noteRoute, useWaitingRoute, waitingRoute } from "@/lib/pinpoints-store";
import { inTheWay, saveForm, savedForm } from "@/lib/trip-form-store";
import { placeForAirport } from "@/lib/trip-suggestions";
import { PinpointsEnded, PinpointsPreview } from "./pinpoints-trip";

const REVIEW = "pinpoints-review";

/** A Pinpoints route for someone who is signed in: reviewed once, then it fills in the New trip form. */
export function PinpointsStart() {
  const router = useRouter();
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const held = useWaitingRoute();
  const [read, setRead] = useState(false);
  /** The trip in the way: what is on the server of it, if anything. */
  const [asked, setAsked] = useState<{ draft: TripDraft | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [left, setLeft] = useState(false);

  // Before the layout does, so the page never looks for a route that isn't there yet.
  useEffect(() => {
    noteRoute();
    setRead(true);
  }, []);
  const now: Waiting | Ended | null = held ? stillWaiting(held, userId) : null;
  const waiting = now && !("ended" in now) ? now : null;
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  /** `route` as it is now, or null when it ended, was put away or this page was left while something loaded. */
  const still = useCallback(
    (route: Waiting): Waiting | null => {
      const kept = waitingRoute();
      if (!here.current || kept?.stage !== "new" || kept.until !== route.until) return null;
      const next = stillWaiting(kept, userId);
      return "ended" in next ? null : next;
    },
    [userId],
  );

  const leave = useCallback(
    (to: string, route: Waiting | null) => {
      setLeft(true);
      keepRoute(route);
      router.replace(to);
    },
    [router],
  );
  const fill = useCallback(
    (route: Waiting) => {
      if (!userId) return;
      saveForm(userId, {
        form: formFromRoute(route.route, localToday(), placeForAirport),
        draftId: null,
        arrival: { source: route.route.source, until: route.until, back: route.route.return_to ?? PINPOINTS_URL },
      });
      toast.success("Draft restored · Confirm dates and travelers", { id: "pinpoints" });
      leave("/trips/new?continue=1", null);
    },
    [userId, leave],
  );
  /** One trip is filled in or reviewed at a time. */
  const accept = useCallback(
    async (route: Waiting) => {
      if (!userId) return;
      setBusy(true);
      if (route.stage !== "new") keepRoute({ ...route, stage: "new" });
      try {
        const draft = await api.drafts.current();
        const next = still(route);
        if (!next) return;
        if (draft || inTheWay(savedForm(userId, localToday()))) setAsked({ draft });
        else fill(next);
      } catch (error) {
        if (still(route)) toast.error(problemText(error));
      } finally {
        setBusy(false);
      }
    },
    [userId, fill, still],
  );
  // Reviewed before signing in. Once: a failed look at the drafts leaves the preview up to try again.
  const reviewed = waiting?.stage === "accepted" ? waiting : null;
  useEffect(() => {
    if (!reviewed || left || !userId) return;
    const seen: Waiting = { ...reviewed, stage: "new" };
    keepRoute(seen);
    void accept(seen);
  }, [reviewed, left, userId, accept]);

  const replace = async () => {
    // Nothing is discarded for a route that is over.
    const route = waiting && still(waiting);
    if (!asked || !route) {
      setAsked(null);
      return;
    }
    setBusy(true);
    try {
      if (asked.draft) await api.drafts.discard(asked.draft.trip_id);
    } catch (error) {
      // Gone already: nothing is left to discard.
      if (!(error instanceof ApiError && [404, 410].includes(error.status))) {
        toast.error(problemText(error));
        setBusy(false);
        return;
      }
    }
    fill(route);
  };
  const keepMine = () => {
    const local = userId ? savedForm(userId, localToday()) : null;
    leave(inTheWay(local) ? "/trips/new?continue=1" : "/trips/review", null);
  };

  let body: ReactNode = <p className={compare.hint}>Loading your trip…</p>;
  if (read && userId && !left) {
    if (!waiting)
      body = <PinpointsEnded ended={now && "ended" in now ? now : endedWith()} signedIn onward={() => leave("/trips", null)} />;
    else
      body = (
        <PinpointsPreview waiting={waiting} onCancel={() => leave("/trips", null)} onLater={() => leave("/trips", { ...waiting, stage: "later" })}>
          <button
            type="button"
            id={REVIEW}
            className={`${compare.yellow} ${compare.fill}`}
            aria-disabled={busy || undefined}
            onClick={() => !busy && void accept(waiting)}
          >
            Review trip details
          </button>
        </PinpointsPreview>
      );
  }
  return (
    <BoardPage testId="pinpoints-trip" chatKey="vacation-tracker-new-chat-expanded">
      {body}
      {asked && waiting && !left && (
        <Sheet title="Replace your draft?" opener={REVIEW} onClose={() => setAsked(null)}>
          <p>Starting from this route will discard your unsaved trip.</p>
          <button type="button" className={`${compare.yellow} ${compare.fill}`} disabled={busy} onClick={() => void replace()}>
            Use saved route
          </button>
          <button type="button" className={`${compare.border} ${compare.fill}`} onClick={keepMine}>
            Keep my draft
          </button>
        </Sheet>
      )}
    </BoardPage>
  );
}
