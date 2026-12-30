"use client";

import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import styles from "./sign-band.module.css";

/** The slim bar's height, which the band's last strip has to pass before the bar shows. */
const SLIM_BAR_PX = 56;

/**
 * The band in one line, fixed to the top once the page has scrolled past the
 * band: the way back, what the page is about, and its one number.
 */
export function SlimBar({
  back,
  title,
  aside,
}: Readonly<{ back: { href: string; label: string }; title: ReactNode; aside?: ReactNode }>) {
  const endRef = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const end = endRef.current;
    if (!end || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => setShown(!entry.isIntersecting && entry.boundingClientRect.top < SLIM_BAR_PX),
      { rootMargin: `-${SLIM_BAR_PX}px 0px 0px 0px` },
    );
    observer.observe(end);
    return () => observer.disconnect();
  }, []);

  return (
    <>
      {/* The band's bottom edge. */}
      <span ref={endRef} className={styles.bandEnd} aria-hidden="true" />
      {shown && (
        <div className={styles.slim} data-testid="slim-bar" data-slim-bar="true">
          <Link href={back.href} className={styles.slimBack} aria-label={back.label}>
            <ArrowLeft size={20} aria-hidden="true" />
          </Link>
          <span className={styles.slimTitle}>{title}</span>
          {aside ? <span className={styles.slimAside}>{aside}</span> : null}
        </div>
      )}
    </>
  );
}
