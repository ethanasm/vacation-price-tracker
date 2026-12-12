import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";
import { AppHeader } from "./app-header";
import styles from "./sign-band.module.css";

export interface SignBandProps {
  title: ReactNode;
  kicker?: ReactNode;
  subtitle?: ReactNode;
  back?: { href: string; label: string };
  actions?: ReactNode;
}

/** The sign-coloured header band: AppHeader, then the page title row. */
export function SignBand({ title, kicker, subtitle, back, actions }: Readonly<SignBandProps>) {
  return (
    <header className={styles.band}>
      <AppHeader />
      <div className={styles.titleRow}>
        <div className={styles.heading}>
          {back ? (
            <Link href={back.href} className={styles.back}>
              <ArrowLeft size={20} aria-hidden="true" />
              {back.label}
            </Link>
          ) : null}
          {kicker ? <div className={styles.kicker}>{kicker}</div> : null}
          <h1 className={styles.title}>{title}</h1>
          {subtitle ? <p className={styles.subtitle}>{subtitle}</p> : null}
        </div>
        {actions ? <div className={styles.actions}>{actions}</div> : null}
      </div>
    </header>
  );
}
