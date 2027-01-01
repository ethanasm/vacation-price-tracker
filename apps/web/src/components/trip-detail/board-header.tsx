"use client";

import { ArrowLeft, MessageSquare, Plane } from "lucide-react";
import Link from "next/link";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import styles from "./trip-detail.module.css";

/** The yellow header of the redesigned pages. */
export function BoardHeader({
  chat,
}: Readonly<{
  chat?: { open: boolean; toggle: (open: boolean) => void } | null;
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
          <Link href="/trips" className={styles.navLink}>
            <ArrowLeft size={18} aria-hidden="true" />
            Trips
          </Link>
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
