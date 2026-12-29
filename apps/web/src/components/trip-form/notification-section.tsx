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
  /** Why the alert works differently now a side is bought (API copy, shown verbatim). */
  adjustmentReason?: string | null;
  errors: TripFormErrors;
  onThresholdTypeChange: (value: string) => void;
  onThresholdValueChange: (value: string) => void;
  onEmailEnabledChange: (value: boolean) => void;
}

export function NotificationSection({
  thresholdType,
  thresholdValue,
  emailEnabled,
  adjustmentReason = null,
  errors,
  onThresholdTypeChange,
  onThresholdValueChange,
  onEmailEnabledChange,
}: NotificationSectionProps) {
  const id = useId();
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
                    type="number"
                    placeholder="Any drop"
                    value={thresholdValue}
                    onChange={(e) => onThresholdValueChange(e.target.value)}
                    min={0}
                    step={0.01}
                    aria-describedby={`${id}-hint`}
                  />
                </div>
                {errors.thresholdValue && (
                  <span className={shared.fieldError} data-field-error>{errors.thresholdValue}</span>
                )}
                <span id={`${id}-hint`} className={shared.fieldHint}>
                  Leave blank to hear about any drop.
                </span>
              </div>
            </div>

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
