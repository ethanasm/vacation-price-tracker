"use client";

import { useId, useState } from "react";
import { EyeOff, Hotel, Plane } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "../../lib/api";
import type { ExcludedOffer } from "../../lib/api";
import styles from "./removed-offers-section.module.css";

export interface RemovedOffersSectionProps {
  tripId: string;
  /** The trip's removed offers, newest first (`trip.excluded_offers ?? []`). */
  offers: ExcludedOffer[];
  /** Called after an offer is restored, so the page can reload the trip. */
  onRestored: () => void;
}

const GROUPS = [
  { kind: "flight", title: "Flights", Icon: Plane },
  { kind: "hotel", title: "Hotels", Icon: Hotel },
] as const;

/**
 * Flight combinations and hotels removed from a trip's tracking, each with a
 * Restore button. Restoring takes effect immediately; it is not part of the
 * edit form's Save.
 */
export function RemovedOffersSection({ tripId, offers, onRestored }: RemovedOffersSectionProps) {
  const idPrefix = useId();
  const [restoringId, setRestoringId] = useState<string | null>(null);
  // Restored rows drop right away, before the page's reload lands.
  const [restoredIds, setRestoredIds] = useState<ReadonlySet<string>>(() => new Set());

  const visible = offers.filter((o) => !restoredIds.has(o.id));

  const handleRestore = async (offer: ExcludedOffer) => {
    setRestoringId(offer.id);
    const dropRow = () => {
      setRestoredIds((prev) => new Set(prev).add(offer.id));
      onRestored();
    };
    try {
      await api.trips.restoreOffer(tripId, offer.id);
      dropRow();
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        // The removed entry is already gone (restored elsewhere, or the list
        // is stale): treat it as restored rather than leave a row that 404s
        // on every retry.
        dropRow();
      } else if (err instanceof ApiError) {
        toast.error(err.detail || "Failed to restore");
      } else {
        toast.error("Failed to restore");
      }
    } finally {
      setRestoringId(null);
    }
  };

  return (
    <div className={styles.section}>
      <div className={styles.sectionHeader}>
        <div className={styles.sectionTitle}>
          <EyeOff className={styles.sectionIcon} />
          <span className={styles.sectionTitleText}>Removed from tracking</span>
        </div>
      </div>
      <div className={styles.sectionContent}>
        {visible.length === 0 ? (
          <p className={styles.emptyState}>
            Nothing removed. Remove a flight or hotel from its row on the trip page.
          </p>
        ) : (
          GROUPS.map(({ kind, title, Icon }) => {
            const rows = visible.filter((o) => o.kind === kind);
            if (rows.length === 0) return null;
            const headingId = `${idPrefix}-${kind}`;
            return (
              <div key={kind} className={styles.group}>
                <h3 id={headingId} className={styles.groupTitle}>
                  <Icon className={styles.groupIcon} aria-hidden="true" />
                  {title}
                </h3>
                <ul className={styles.list} aria-labelledby={headingId}>
                  {rows.map((offer) => (
                    <li key={offer.id} className={styles.row}>
                      <span className={styles.label} title={offer.label}>
                        {offer.label}
                      </span>
                      <button
                        type="button"
                        className={styles.restoreButton}
                        aria-label={`Restore ${offer.label}`}
                        disabled={restoringId !== null}
                        onClick={() => handleRestore(offer)}
                      >
                        Restore
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
