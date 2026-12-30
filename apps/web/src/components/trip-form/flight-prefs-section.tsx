"use client";

import { Checkbox } from "../ui/checkbox";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { PurchaseRecord } from "../aurora/purchase-record";
import type { Purchase } from "../../lib/api";
import { PURCHASE_COPY } from "../../lib/purchases";
import { CollapsibleSection } from "./collapsible-section";
import { trackingBadge } from "./tracking-badge";
import { AIRLINE_NAMES, airlineCode } from "../../lib/airlines";
import { getAirlineName } from "../../lib/format";
import { flightSummary } from "../../lib/trip-filters";
import { TagInput } from "./tag-input";
import { CABIN_CLASSES, FARE_SETTINGS, STOPS_MODES } from "./constants";
import shared from "./form-section.module.css";
import styles from "./flight-prefs-section.module.css";

const AIRLINE_SUGGESTIONS = Object.keys(AIRLINE_NAMES).sort((a, b) =>
  getAirlineName(a).localeCompare(getAirlineName(b)),
);

export interface FlightPrefsSectionProps {
  isOpen: boolean;
  trackEnabled?: boolean;
  cabin: string;
  stopsMode: string;
  airlines: string[];
  includeBasicFares?: boolean;
  includeAgencyFares?: boolean;
  onToggle: () => void;
  onTrackEnabledChange?: (value: boolean) => void;
  /** The side's purchase: its record line and Undo replace the tracking switch. */
  purchase?: Purchase | null;
  onUndoPurchase?: (purchase: Purchase) => void;
  isUndoingPurchase?: boolean;
  onCabinChange: (value: string) => void;
  onStopsModeChange: (value: string) => void;
  onAirlinesChange: (value: string[]) => void;
  onIncludeBasicFaresChange?: (value: boolean) => void;
  onIncludeAgencyFaresChange?: (value: boolean) => void;
}

export function FlightPrefsSection({
  isOpen,
  trackEnabled = true,
  cabin,
  stopsMode,
  airlines,
  includeBasicFares = false,
  includeAgencyFares = false,
  onToggle,
  onTrackEnabledChange = () => {},
  purchase = null,
  onUndoPurchase = () => {},
  isUndoingPurchase = false,
  onCabinChange,
  onStopsModeChange,
  onAirlinesChange,
  onIncludeBasicFaresChange = () => {},
  onIncludeAgencyFaresChange = () => {},
}: FlightPrefsSectionProps) {
  const disabled = !trackEnabled;
  const fares = [
    { ...FARE_SETTINGS.basic, checked: includeBasicFares, onChange: onIncludeBasicFaresChange },
    { ...FARE_SETTINGS.agencies, checked: includeAgencyFares, onChange: onIncludeAgencyFaresChange },
  ];
  return (
    <CollapsibleSection
      title="Flight Preferences"
      summary={
        trackEnabled && !purchase
          ? flightSummary({ cabin, stopsMode, airlines, includeBasicFares, includeAgencyFares })
          : undefined
      }
      {...trackingBadge(purchase ? PURCHASE_COPY.flight.chip : null, trackEnabled)}
      isOpen={isOpen}
      onToggle={onToggle}
    >
      {purchase ? (
        <PurchaseRecord purchase={purchase} onUndo={onUndoPurchase} isUndoing={isUndoingPurchase} />
      ) : (
        <div className={shared.toggleRow}>
          <Checkbox
            id="track-flights"
            aria-labelledby="track-flights-label"
            checked={trackEnabled}
            onCheckedChange={(v) => onTrackEnabledChange(v === true)}
          />
          <Label id="track-flights-label" htmlFor="track-flights" className={shared.toggleText}>
            Track Flight Prices
          </Label>
        </div>
      )}
      <div
        className={shared.fieldStack}
        aria-disabled={disabled}
      >
        <div className={shared.field}>
          <Label className={shared.fieldLabel}>Cabin Class</Label>
          <div className={styles.cabinChips} role="group" aria-label="Cabin Class">
            {CABIN_CLASSES.map((c) => {
              const selected = c.value === cabin;
              return (
                <button
                  key={c.value}
                  type="button"
                  className={`${styles.cabinChip} ${selected ? styles.cabinChipSelected : ""}`}
                  aria-pressed={selected}
                  disabled={disabled}
                  onClick={() => onCabinChange(c.value)}
                >
                  {c.label}
                </button>
              );
            })}
          </div>
        </div>
        <div className={shared.field}>
          <span className={shared.fieldLabel}>Fares</span>
          {fares.map((fare) => (
            <div key={fare.id} className={styles.fareRow}>
              <span className={styles.fareText}>
                <Label id={`${fare.id}-label`} htmlFor={fare.id} className={shared.toggleText}>
                  {fare.title}
                </Label>
                <span id={`${fare.id}-hint`} className={shared.fieldHint}>
                  {fare.hint}
                </span>
              </span>
              <Switch
                id={fare.id}
                aria-labelledby={`${fare.id}-label`}
                aria-describedby={`${fare.id}-hint`}
                checked={fare.checked}
                onCheckedChange={fare.onChange}
                disabled={disabled}
              />
            </div>
          ))}
        </div>
        <div className={shared.gridTwo}>
          <div className={shared.field}>
            <Label className={shared.fieldLabel}>Stops</Label>
            <Select
              value={stopsMode}
              onValueChange={onStopsModeChange}
              disabled={disabled}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {STOPS_MODES.map((s) => (
                  <SelectItem key={s.value} value={s.value}>
                    {s.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className={shared.field}>
            <Label htmlFor="airlines" className={shared.fieldLabel}>
              Airlines
            </Label>
            <TagInput
              tags={airlines}
              onTagsChange={onAirlinesChange}
              placeholder="e.g., United, Delta"
              suggestions={AIRLINE_SUGGESTIONS}
              parse={airlineCode}
              format={getAirlineName}
              notFound="No airline by that name. Try its two-letter code."
              id="airlines"
              disabled={disabled}
            />
            <span className={shared.fieldHint}>
              Leave blank for any airline. With airlines here, only flights on them are priced.
            </span>
          </div>
        </div>
      </div>
    </CollapsibleSection>
  );
}
