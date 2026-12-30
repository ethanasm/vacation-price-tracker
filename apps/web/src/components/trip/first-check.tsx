"use client";

import { RefreshCw, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Pictogram } from "@/components/ui/pictogram";
import { firstCheckCopy } from "@/lib/first-check";
import styles from "./first-check.module.css";

/** The whole page of a trip that has no price yet: what is happening, and what comes next. */
export function FirstCheck({
  trip,
  history,
  trackFlights,
  checking,
  lastCheckAt,
  onRetry,
}: Readonly<{
  trip: Parameters<typeof firstCheckCopy>[0];
  history: Parameters<typeof firstCheckCopy>[1];
  trackFlights: boolean;
  checking: boolean;
  /** When this page last had a check start, 0 if it hasn't. */
  lastCheckAt: number;
  onRetry: () => void;
}>) {
  const { title, lines, canRetry } = firstCheckCopy(trip, history, { trackFlights, checking, lastCheckAt });
  return (
    <section className={styles.panel} data-testid="first-check" aria-busy={checking}>
      <Pictogram icon={Search} />
      <div role="status">
        <h2 className={styles.title}>{title}</h2>
        {lines.map((line) => (
          <p key={line} className={styles.line}>
            {line}
          </p>
        ))}
      </div>
      {checking && <span className={styles.bar} aria-hidden="true" />}
      {canRetry && (
        <Button type="button" onClick={onRetry} className={styles.retry}>
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          Check again
        </Button>
      )}
    </section>
  );
}
