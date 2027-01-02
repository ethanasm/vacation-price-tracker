"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/api";
import {
  type Comparison,
  comparesTrip,
  type NearbyStart,
  POLL_MS,
} from "@/lib/compare";
import { errorMessage, logClientEvent } from "@/lib/telemetry";

export interface ComparisonState {
  /** False until the first read has answered. */
  ready: boolean;
  /** Why the page has nothing to show, in words. */
  failed: string | null;
  /** News stopped coming while it runs; it goes on by itself on the server. */
  offline: boolean;
  /** The trip it compares around, when it started from one. */
  nearby: NearbyStart | null;
  comparison: Comparison | null;
  show: (comparison: Comparison) => void;
  reload: () => Promise<void>;
}

/** The last comparison, kept up to date while it runs. With a trip, only one made from that trip's search. */
export function useComparison(tripId: string | null): ComparisonState {
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [nearby, setNearby] = useState<NearbyStart | null>(null);
  const [comparison, setComparison] = useState<Comparison | null>(null);
  /** Counts the reads, so an answer that comes after a newer one is dropped. */
  const turn = useRef(0);

  const show = useCallback((next: Comparison) => {
    turn.current += 1;
    setOffline(false);
    setComparison(next);
  }, []);

  const reload = useCallback(async () => {
    turn.current += 1;
    const mine = turn.current;
    setFailed(null);
    try {
      const [start, last] = await Promise.all([
        tripId ? api.comparisons.nearby(tripId) : null,
        api.comparisons.newest(),
      ]);
      if (mine !== turn.current) return;
      setNearby(start);
      setComparison(
        last && (!start || comparesTrip(last, start)) ? last : null,
      );
    } catch (error) {
      if (mine !== turn.current) return;
      setFailed(problemText(error));
      logClientEvent("compare.load.failed", {
        message: errorMessage(error),
        level: "warn",
        context: {
          status: error instanceof ApiError ? error.status : undefined,
          trip_id: tripId ?? undefined,
        },
      });
    } finally {
      setReady(true);
    }
  }, [tripId]);

  useEffect(() => {
    void reload();
    return () => {
      turn.current += 1;
    };
  }, [reload]);

  const running = comparison?.status === "running" ? comparison.id : null;
  useEffect(() => {
    if (!running) return;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    let misses = 0;
    const ask = async () => {
      const mine = turn.current;
      try {
        const next = await api.comparisons.get(running);
        if (stopped) return;
        // An answer older than what is shown is dropped, but the asking goes on.
        if (mine === turn.current) {
          misses = 0;
          setOffline(false);
          setComparison(next);
          if (next.status !== "running") return;
        }
      } catch (error) {
        if (stopped) return;
        if (mine === turn.current) {
          misses += 1;
          if (error instanceof ApiError && error.status === 404) {
            setComparison(null);
            setFailed(problemText(error));
            return;
          }
          if (misses > 1) setOffline(true);
        }
      }
      timer = setTimeout(ask, POLL_MS * Math.min(misses + 1, 5));
    };
    timer = setTimeout(ask, POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [running]);

  return { ready, failed, offline, nearby, comparison, show, reload };
}

/** What the server said went wrong, or a sentence of ours. */
export function problemText(error: unknown): string {
  if (error instanceof ApiError) return error.detail || error.message;
  return "Couldn't reach Vacation Price Tracker. Check your connection and try again.";
}
