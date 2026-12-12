import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { AppHeader } from "./shell/app-header";
import { Pictogram } from "./ui/pictogram";
import styles from "./status-screen.module.css";

export interface StatusScreenProps {
  icon: LucideIcon;
  tone: "stop" | "mute";
  title: string;
  text: ReactNode;
  /** How much room to fill: the viewport, a page body, or a spot inside a page. */
  fill?: "screen" | "page" | "inline";
  headingLevel?: 1 | 2;
  actions?: ReactNode;
  children?: ReactNode;
}

/** Centred panel for denied, error and session-expired states. */
export function StatusScreen({
  icon,
  tone,
  title,
  text,
  fill = "page",
  headingLevel = 1,
  actions,
  children,
}: Readonly<StatusScreenProps>) {
  const Heading = headingLevel === 1 ? "h1" : "h2";
  return (
    <div className={`${styles.wrap} ${styles[fill]}`}>
      <div className={styles.panel}>
        <Pictogram icon={icon} tone={tone} />
        <Heading className={styles.title}>{title}</Heading>
        <p className={styles.text}>{text}</p>
        {actions ? <div className={styles.actions}>{actions}</div> : null}
        {children}
      </div>
    </div>
  );
}

/** The dev-only error details block shared by the error page and boundary. */
export function DevErrorDetails({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <details className={styles.details}>
      <summary>Error details (development only)</summary>
      <pre>{children}</pre>
    </details>
  );
}

/** The sign band with only the app header, for screens that have no page title. */
export function StatusBand() {
  return (
    <header className={styles.band}>
      <AppHeader />
    </header>
  );
}
