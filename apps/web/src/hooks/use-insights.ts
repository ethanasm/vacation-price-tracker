"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, type InsightsSummary, type TripInsight } from "@/lib/api";
import { errorMessage, logClientEvent } from "@/lib/telemetry";

/** Bumps closer together than this cause one refetch (a refresh-all's burst of SSE updates). */
export const INSIGHTS_REFETCH_DEBOUNCE_MS = 2000;

export interface InsightsState {
  /** The cards' request: loading until the first answer, error only when there is nothing to show. */
  status: "loading" | "ready" | "error";
  trips: TripInsight[] | null;
  /** The summary loads after the cards; a failure hides it and leaves the cards alone. */
  summaryStatus: "loading" | "ready" | "hidden";
  summary: InsightsSummary | null;
}

const INITIAL: InsightsState = { status: "loading", trips: null, summaryStatus: "loading", summary: null };

/**
 * Loads the home page's insights: the cards first, then the summary, so the
 * cards never wait on the model. Refetches when `version` changes, debounced.
 * A background refetch that fails keeps the cards already on screen.
 */
export function useInsights(version: number): InsightsState & { retry: () => void } {
  const [state, setState] = useState<InsightsState>(INITIAL);
  // Each load takes a ticket; an answer for an older ticket (or after unmount) is dropped.
  const ticketRef = useRef(0);

  const load = useCallback(async () => {
    const ticket = ++ticketRef.current;
    const current = () => ticket === ticketRef.current;

    let trips: TripInsight[];
    try {
      trips = (await api.insights.get()).data.trips;
    } catch (err) {
      if (!current()) return;
      console.error("Failed to load insights:", errorMessage(err));
      logClientEvent("insights.load_failed", {
        message: "Couldn't load insights",
        level: "error",
        context: { status: err instanceof ApiError ? err.status : undefined },
      });
      setState((prev) => (prev.trips ? prev : { ...INITIAL, status: "error", summaryStatus: "hidden" }));
      return;
    }
    if (!current()) return;

    const hasTrips = trips.length > 0;
    setState((prev) => ({
      status: "ready",
      trips,
      summary: hasTrips ? prev.summary : null,
      summaryStatus: !hasTrips ? "hidden" : prev.summary ? "ready" : "loading",
    }));
    if (!hasTrips) return;

    try {
      const summary = (await api.insights.summary()).data;
      if (current()) setState((prev) => ({ ...prev, summary, summaryStatus: "ready" }));
    } catch {
      if (current()) setState((prev) => ({ ...prev, summary: null, summaryStatus: "hidden" }));
    }
  }, []);

  useEffect(() => {
    void load();
    return () => {
      ticketRef.current++;
    };
  }, [load]);

  const initialVersion = useRef(version);
  useEffect(() => {
    if (version === initialVersion.current) return;
    const timer = setTimeout(() => void load(), INSIGHTS_REFETCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [version, load]);

  const retry = useCallback(() => {
    setState(INITIAL);
    void load();
  }, [load]);

  return { ...state, retry };
}
