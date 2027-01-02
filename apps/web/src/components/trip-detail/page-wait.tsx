"use client";

import { useEffect, useState } from "react";
import journeys from "@/components/journeys/journeys.module.css";
import { useFeatures } from "@/context/FeaturesContext";
import { BoardBand, BoardTabs } from "./board-band";
import styles from "./trip-detail.module.css";

/** Drawn but not answering yet, so the links don't move when the page comes. */
const CHAT = { open: false, toggle: () => {} };

const LATE_MS = 8_000;

/**
 * What a page under /trips shows until the server has said which design it gets, and while it
 * loads. Never the old design: it would only flash by. Mobile twin: components/journeys/page-wait.tsx.
 */
export function PageWait({
  title,
  home = false,
  locked = false,
}: Readonly<{ title?: string; home?: boolean; locked?: boolean }>) {
  const { ready, failed, refresh } = useFeatures();
  // A request can hang without failing, the one for the account before this one included.
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), LATE_MS);
    return () => clearTimeout(timer);
  }, []);
  const chat = locked ? null : CHAT;
  return (
    <div className={styles.page} data-scroll="page" data-testid="page-wait">
      <BoardBand chat={chat} home={home} locked={locked} />
      <div className={styles.shell}>
        {title && <h1 className={styles.name}>{title}</h1>}
        {failed || (late && !ready) ? (
          <div className={styles.notice} role="alert">
            <span>We couldn&apos;t load this page.</span>
            <button type="button" className={styles.noticeButton} onClick={() => void refresh()}>
              Try again
            </button>
          </div>
        ) : (
          <div className={journeys.skeleton} role="status" style={{ marginTop: 18 }}>
            <span className="sr-only">Loading…</span>
          </div>
        )}
      </div>
      {!locked && <BoardTabs chat={chat} />}
    </div>
  );
}
