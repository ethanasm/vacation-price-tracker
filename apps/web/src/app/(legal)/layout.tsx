import Link from "next/link";
import type { ReactNode } from "react";
import { Plane } from "lucide-react";
import { LegalLinks } from "../../components/legal-links";
import { Pictogram } from "../../components/ui/pictogram";
import styles from "./legal.module.css";

/**
 * Shell for the public pages (/support, /privacy, /terms, /account-deletion).
 * They must render signed out: the sign-in footer, the mobile app's settings
 * screen and the app-store listings all link here. Nothing in this tree reads
 * the session, and the middleware only guards /trips.
 */
export default function LegalLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <div className={styles.shell} data-legal-page="">
      <header className={styles.header}>
        <Link href="/" className={styles.brand}>
          <Pictogram icon={Plane} size="sm" />
          Vacation Price Tracker
        </Link>
      </header>
      <main className={styles.main}>
        {children}
        <LegalLinks className={styles.links} />
      </main>
    </div>
  );
}
