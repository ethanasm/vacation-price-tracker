"use client";

import { AlertTriangle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Pictogram } from "@/components/ui/pictogram";
import { Skeleton } from "@/components/ui/skeleton";
import type { InsightsState } from "@/hooks/use-insights";
import type { InsightsSummary as Summary } from "@/lib/api";
import { INSIGHTS_COPY } from "@/lib/insights";
import styles from "./insights.module.css";

/** Where the trip list is: the summary hides once the list has loaded empty or failed. */
export type InsightsListState = "loading" | "ready" | "empty" | "error";

/** The summary, or a two-line skeleton until it arrives. */
function SummaryText({ summary }: Readonly<{ summary: Summary | null }>) {
  if (!summary) {
    return (
      <div className={styles.summaryLoading} data-testid="insights-summary" aria-busy="true">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="mt-1.5 h-4 w-3/5" />
      </div>
    );
  }
  const ai = summary.source === "ai";
  return (
    <div className={styles.summary} data-testid="insights-summary" aria-busy="false">
      <span className={styles.kicker}>{ai ? INSIGHTS_COPY.kickerAi : INSIGHTS_COPY.kickerFallback}</span>
      <p className={styles.summaryText}>{summary.text}</p>
    </div>
  );
}

/**
 * The summary across the trips, above the list. Each trip's own verdict is on
 * its row, so this is the only insight that isn't about one trip.
 */
export function InsightsSummary({
  insights,
  onRetry,
  listState,
  className,
}: Readonly<{
  insights: InsightsState;
  onRetry: () => void;
  listState: InsightsListState;
  className?: string;
}>) {
  // Nothing to read: the list's own empty or failed state says what to do.
  if (listState === "empty" || listState === "error") return null;
  // No active trip (every trip paused or past), or no summary to show.
  if (insights.trips?.length === 0) return null;
  const failed = insights.status === "error";
  if (!failed && insights.summaryStatus === "hidden") return null;

  return (
    <section className={`${styles.band} ${className ?? ""}`} data-testid="insights" aria-label={INSIGHTS_COPY.heading}>
      {failed ? (
        <div className={styles.error} role="alert">
          <Pictogram icon={AlertTriangle} tone="stop" />
          <p className={styles.errorText}>{INSIGHTS_COPY.error}</p>
          <Button variant="outline" onClick={onRetry} data-testid="insights-retry">
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            {INSIGHTS_COPY.retry}
          </Button>
        </div>
      ) : (
        <SummaryText summary={insights.summary} />
      )}
    </section>
  );
}
