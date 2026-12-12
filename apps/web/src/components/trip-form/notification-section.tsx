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
  const emailId = useId();
  return (
    <section className={shared.section}>
      <div className={shared.sectionHeader}>
        <h2 className={shared.sectionTitle}>Price Alerts</h2>
      </div>
      <div className={shared.sectionContent}>
        <div className={shared.gridTwo}>
          <div className={shared.field}>
            <Label className={shared.fieldLabel}>Alert me when</Label>
            <Select value={thresholdType} onValueChange={onThresholdTypeChange}>
              <SelectTrigger>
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
            <Label className={shared.fieldLabel}>Drops below</Label>
            <div className={styles.currencyInput}>
              <span className={styles.currencySymbol}>$</span>
              <Input
                type="number"
                placeholder="2000"
                value={thresholdValue}
                onChange={(e) => onThresholdValueChange(e.target.value)}
                min={0}
                step={0.01}
              />
            </div>
            {errors.thresholdValue && (
              <span className={shared.fieldError}>{errors.thresholdValue}</span>
            )}
          </div>
        </div>

        {adjustmentReason && (
          <p className={styles.adjustmentReason} data-testid="alert-adjustment-reason">
            <Bell className={styles.adjustmentIcon} aria-hidden="true" />
            {adjustmentReason}
          </p>
        )}

        <div>
          <div className={shared.toggleRow}>
            <Switch
              id={`${emailId}-switch`}
              checked={emailEnabled}
              onCheckedChange={onEmailEnabledChange}
              aria-labelledby={`${emailId}-label`}
              aria-describedby={`${emailId}-hint`}
            />
            <Label
              id={`${emailId}-label`}
              htmlFor={`${emailId}-switch`}
              className={shared.toggleText}
            >
              Email Notifications
            </Label>
          </div>
          <span id={`${emailId}-hint`} className={`${shared.fieldHint} ${styles.emailHint}`}>
            Get notified via email when prices drop
          </span>
        </div>
      </div>
    </section>
  );
}
