"use client";

import { useId, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { ChevronDown } from "lucide-react";
import { Chip, type ChipKind } from "../ui/chip";
import shared from "./form-section.module.css";
import styles from "./collapsible-section.module.css";

export interface CollapsibleSectionProps {
  title: string;
  /** Optional status chip beside the title ("Tracked", "Not tracked", "Flights bought"). */
  badge?: string;
  badgeKind?: ChipKind;
  badgeIcon?: LucideIcon;
  /** What the closed section holds, in one line. */
  summary?: string;
  isOpen: boolean;
  onToggle: () => void;
  children: ReactNode;
}

/** A panel whose header button shows and hides its body. */
export function CollapsibleSection({
  title,
  badge,
  badgeKind = "learn",
  badgeIcon,
  summary,
  isOpen,
  onToggle,
  children,
}: CollapsibleSectionProps) {
  const contentId = useId();
  const summaryId = useId();
  const shownSummary = isOpen ? undefined : summary;
  return (
    <section className={shared.section}>
      <h2 className={shared.sectionTitle}>
        <button
          type="button"
          className={styles.sectionHeader}
          onClick={onToggle}
          aria-expanded={isOpen}
          aria-controls={contentId}
          aria-describedby={shownSummary ? summaryId : undefined}
        >
          <span className={styles.sectionTitleText}>{title}</span>
          <span className={styles.sectionMeta}>
            {badge && (
              <Chip kind={badgeKind} icon={badgeIcon}>
                {badge}
              </Chip>
            )}
            <ChevronDown
              aria-hidden="true"
              className={`${styles.chevron} ${isOpen ? styles.chevronOpen : ""}`}
            />
          </span>
        </button>
      </h2>
      {shownSummary && (
        <p id={summaryId} className={styles.summary}>
          {shownSummary}
        </p>
      )}
      <div
        id={contentId}
        className={`${shared.sectionContent} ${styles.sectionContent} ${!isOpen ? styles.sectionCollapsed : ""}`}
      >
        {children}
      </div>
    </section>
  );
}
