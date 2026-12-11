"use client";

import { AlertCircle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useInsights } from "@/hooks/use-insights";
import type { InsightsSummary } from "@/lib/api";
import { INSIGHTS_COPY } from "@/lib/insights";
import { TripInsightCard } from "./trip-insight-card";
import styles from "./insights.module.css";

/** Where the trip list is: the column hides once the list has loaded empty or failed. */
export type InsightsListState = "loading" | "ready" | "empty" | "error";

/** The summary, or a two-line skeleton until it arrives. */
function Summary({ summary }: Readonly<{ summary: InsightsSummary | null }>) {
  if (!summary) {
    return (
      <div className={styles.summary} data-testid="insights-summary" aria-busy="true">
        <Skeleton className="h-3 w-full" />
        <Skeleton className="mt-2 h-3 w-2/3" />
      </div>
    );
  }
  const ai = summary.source === "ai";
  return (
    <div className={styles.summary} data-testid="insights-summary" aria-busy="false">
      <span className={`${styles.kicker} ${ai ? styles.kickerAi : ""}`}>
        {ai ? INSIGHTS_COPY.kickerAi : INSIGHTS_COPY.kickerFallback}
      </span>
      <p className={styles.summaryText}>{summary.text}</p>
    </div>
  );
}

function CardSkeletons() {
  return (
    <div className={styles.list} aria-busy="true">
      {[0, 1].map((i) => (
        <div key={i} className={styles.card}>
          <Skeleton className="h-4 w-2/5" />
          <Skeleton className="mt-2 h-3 w-1/3" />
          <Skeleton className="mt-4 h-3 w-full" />
          <Skeleton className="mt-2 h-3 w-4/5" />
        </div>
      ))}
    </div>
  );
}

/**
 * The home page's insights: a summary on top, then one buy-now-or-wait card
 * per active trip. Mounted whether or not the trip list is loading; it has
 * its own skeleton and refetches when `version` changes. `tripIds` (the
 * loaded list) hides the card of a trip deleted since the last fetch.
 */
export function InsightsColumn({
  version,
  listState,
  tripIds,
  className,
}: Readonly<{ version: number; listState: InsightsListState; tripIds?: readonly string[]; className?: string }>) {
  const { status, trips: loaded, summaryStatus, summary, retry } = useInsights(version);
  // A deleted trip's card lingers until the refetch lands; once the list is ready, show only trips in it.
  const trips =
    loaded && tripIds && listState === "ready" ? loaded.filter((trip) => tripIds.includes(trip.trip_id)) : loaded;

  // Nothing to read: the list's own empty or failed state says what to do.
  if (listState === "empty" || listState === "error") return null;
  // No active trip to read (every trip paused or past): no column, and no summary was asked for.
  if (trips?.length === 0) return null;

  return (
    <section
      className={`${styles.column} ${className ?? ""}`}
      data-testid="insights"
      aria-labelledby="insights-heading"
    >
      <h2 id="insights-heading" className={styles.heading}>
        {INSIGHTS_COPY.heading}
      </h2>

      {status === "error" ? (
        <div className={styles.error} role="alert">
          <AlertCircle className={styles.errorIcon} aria-hidden="true" />
          <p className={styles.errorText}>{INSIGHTS_COPY.error}</p>
          <Button variant="outline" size="sm" onClick={retry} data-testid="insights-retry">
            <RefreshCw className="h-4 w-4" />
            {INSIGHTS_COPY.retry}
          </Button>
        </div>
      ) : (
        <>
          {summaryStatus !== "hidden" && <Summary summary={summary} />}
          {trips ? (
            <div className={styles.list}>
              {trips.map((trip) => (
                <TripInsightCard key={trip.trip_id} trip={trip} />
              ))}
            </div>
          ) : (
            <CardSkeletons />
          )}
          <p className={styles.footnote}>{INSIGHTS_COPY.footnote}</p>
        </>
      )}
    </section>
  );
}
