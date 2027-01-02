"use client";

import { useId } from "react";
import { Bell } from "lucide-react";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { THRESHOLD_TYPES } from "./constants";
import type { TripFormErrors } from "./types";
import shared from "./form-section.module.css";
import styles from "./notification-section.module.css";

export interface NotificationSectionProps {
  thresholdType: string;
  thresholdValue: string;
  /** Whether the alert is on (`email_enabled`, which gates push too). */
  emailEnabled: boolean;
  /** Which prices the trip tracks; an alert on the other side can't go off. */
  trackFlights: boolean;
  trackHotels: boolean;
  /** Why the alert works differently now a side is bought (API copy, shown verbatim). */
  adjustmentReason?: string | null;
  errors: TripFormErrors;
  onThresholdTypeChange: (value: string) => void;
  onThresholdValueChange: (value: string) => void;
  /** Left the price field: from then on its error shows. */
  onThresholdValueBlur?: () => void;
  onEmailEnabledChange: (value: boolean) => void;
}

/** Why an alert on a side the trip doesn't track can't go off, or null. */
function untrackedAlertNote(type: string, trackFlights: boolean, trackHotels: boolean): string | null {
  if (type === "flight_total" && !trackFlights) return "This trip doesn't track flights, so this alert won't go off.";
  if (type === "hotel_total" && !trackHotels) return "This trip doesn't track hotels, so this alert won't go off.";
  return null;
}

export function NotificationSection({
  thresholdType,
  thresholdValue,
  emailEnabled,
  trackFlights,
  trackHotels,
  adjustmentReason = null,
  errors,
  onThresholdTypeChange,
  onThresholdValueChange,
  onThresholdValueBlur,
  onEmailEnabledChange,
}: NotificationSectionProps) {
  const id = useId();
  // With a side bought, adjustmentReason already says why the alert is off.
  const untracked = adjustmentReason ? null : untrackedAlertNote(thresholdType, trackFlights, trackHotels);
  return (
    <section className={shared.section}>
      <div className={shared.sectionHeader}>
        <h2 className={shared.sectionTitle}>Price Alerts</h2>
      </div>
      <div className={shared.sectionContent}>
        <div className={shared.toggleRow}>
          <Switch
            id={`${id}-switch`}
            checked={emailEnabled}
            onCheckedChange={onEmailEnabledChange}
            aria-labelledby={`${id}-label`}
          />
          <Label id={`${id}-label`} htmlFor={`${id}-switch`} className={shared.toggleText}>
            Tell me when the price drops
          </Label>
        </div>

        {emailEnabled && (
          <>
            <div className={shared.gridTwo}>
              <div className={shared.field}>
                <Label className={shared.fieldLabel}>Price to watch</Label>
                <Select value={thresholdType} onValueChange={onThresholdTypeChange}>
                  <SelectTrigger aria-label="Price to watch">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {THRESHOLD_TYPES.map((t) => (
                      <SelectItem key={t.value} value={t.value}>
                        {t.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className={shared.field}>
                <Label className={shared.fieldLabel} htmlFor={`${id}-price`}>
                  Alert me below (optional)
                </Label>
                <div className={styles.currencyInput}>
                  <span className={styles.currencySymbol}>$</span>
                  <Input
                    id={`${id}-price`}
                    // Not type="number": that drops a typed comma, and 185,25 becomes 18525.
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="Any drop"
                    value={thresholdValue}
                    onChange={(e) => onThresholdValueChange(e.target.value)}
                    onBlur={onThresholdValueBlur}
                    aria-invalid={errors.thresholdValue ? true : undefined}
                    aria-describedby={errors.thresholdValue ? `${id}-error ${id}-hint` : `${id}-hint`}
                  />
                </div>
                {errors.thresholdValue && (
                  <span id={`${id}-error`} className={shared.fieldError} data-field-error>{errors.thresholdValue}</span>
                )}
                <span id={`${id}-hint`} className={shared.fieldHint}>
                  Leave blank to hear about any drop.
                </span>
              </div>
            </div>

            {untracked && (
              <p className={styles.adjustmentReason} role="status">
                <Bell className={styles.adjustmentIcon} aria-hidden="true" />
                {untracked}
              </p>
            )}
            {adjustmentReason && (
              <p className={styles.adjustmentReason} data-testid="alert-adjustment-reason">
                <Bell className={styles.adjustmentIcon} aria-hidden="true" />
                {adjustmentReason}
              </p>
            )}
          </>
        )}
      </div>
    </section>
  );
}
