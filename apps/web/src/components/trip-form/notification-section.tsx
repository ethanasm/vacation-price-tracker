"use client";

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
  return (
    <div className={styles.section}>
      <div className={styles.sectionHeader}>
        <div className={styles.sectionTitle}>
          <Bell className={styles.sectionIcon} />
          <span className={styles.sectionTitleText}>Price Alerts</span>
        </div>
      </div>
      <div className={styles.sectionContent}>
        <div className={styles.gridTwo}>
          <div className={styles.field}>
            <Label className={styles.fieldLabel}>Alert me when</Label>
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
          <div className={styles.field}>
            <Label className={styles.fieldLabel}>Drops below</Label>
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
              <span className={styles.fieldError}>{errors.thresholdValue}</span>
            )}
          </div>
        </div>

        {adjustmentReason && (
          <p className={styles.adjustmentReason} data-testid="alert-adjustment-reason">
            {adjustmentReason}
          </p>
        )}

        <div>
          <div className={styles.toggleRow}>
            <div className={styles.toggleLabel}>
              <span className={styles.toggleTitle}>Email Notifications</span>
              <span className={styles.toggleDescription}>
                Get notified via email when prices drop
              </span>
            </div>
            <Switch
              checked={emailEnabled}
              onCheckedChange={onEmailEnabledChange}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
