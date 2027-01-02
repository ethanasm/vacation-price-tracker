"use client";

import { ArrowLeft, MessageSquare, Plane } from "lucide-react";
import Link from "next/link";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import styles from "./trip-detail.module.css";

/** The chat beside the page, or null where it isn't offered. */
type Chat = { open: boolean; toggle: (open: boolean) => void } | null;

/**
 * The yellow band over a page in the trip page's design. On a phone its links are in
 * `BoardTabs`. `home` is the trips list itself, which has nothing to go back to.
 */
export function BoardBand({
  chat,
  home = false,
  locked = false,
}: Readonly<{
  chat: Chat;
  home?: boolean;
  /** No plan, so there are no trips to go to. */
  locked?: boolean;
}>) {
  return (
    <header className={styles.band}>
      <div className={styles.bandInner}>
        <Link href="/trips" className={styles.brand}>
          <span className={styles.brandTile} aria-hidden="true">
            <Plane size={19} />
          </span>
          Vacation Price Tracker
        </Link>
        <nav className={styles.nav} aria-label="Main">
          {!locked && (
            <Link
              href="/trips"
              className={styles.navLink}
              aria-current={home ? "page" : undefined}
            >
              {!home && <ArrowLeft size={18} aria-hidden="true" />}
              Trips
            </Link>
          )}
          {chat && (
            <button
              type="button"
              className={styles.navLink}
              aria-expanded={chat.open}
              onClick={() => chat.toggle(!chat.open)}
            >
              <MessageSquare size={18} aria-hidden="true" />
              Chat
            </button>
          )}
          <span className={styles.theme}>
            <ThemeToggle />
          </span>
        </nav>
      </div>
    </header>
  );
}

/** The phone's Trips and Chat bar. */
export function BoardTabs({ chat }: Readonly<{ chat: Chat }>) {
  return (
    <nav className={styles.tabs} aria-label="Trips and chat">
      <Link
        href="/trips"
        className={`${styles.tab} ${chat?.open ? "" : styles.tabOn}`}
        aria-current={chat?.open ? undefined : "page"}
      >
        <Plane size={20} aria-hidden="true" />
        Trips
      </Link>
      {chat && (
        <button
          type="button"
          className={`${styles.tab} ${chat.open ? styles.tabOn : ""}`}
          aria-expanded={chat.open}
          onClick={() => chat.toggle(!chat.open)}
        >
          <MessageSquare size={19} aria-hidden="true" />
          Chat
        </button>
      )}
    </nav>
  );
}
