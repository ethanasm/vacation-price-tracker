"use client";

import { useEffect, useRef } from "react";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { DatePicker } from "../ui/date-picker";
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
import { TagInput } from "./tag-input";
import {
  ROOM_SELECTION_MODES,
  ROOM_TYPES,
  VIEW_TYPES,
  ROOM_COUNTS,
  ADULTS_PER_ROOM_COUNTS,
  MIN_STAR_RATINGS,
} from "./constants";
import shared from "./form-section.module.css";

/**
 * Opens Hotel Preferences when hotel tracking is on and the required city is
 * empty, so the field that blocks Create or Save is visible (W-FORM-1). It
 * opens once each time that condition becomes true; the user can still
 * collapse the section afterwards.
 */
export function useRevealHotelCity({
  trackHotels,
  city,
  isOpen,
  setOpen,
}: Readonly<{
  trackHotels: boolean;
  city: string;
  isOpen: boolean;
  setOpen: (open: boolean) => void;
}>): void {
  const needsCity = trackHotels && !city.trim();
  const wasNeeded = useRef(false);
  useEffect(() => {
    if (needsCity && !wasNeeded.current && !isOpen) setOpen(true);
    wasNeeded.current = needsCity;
  }, [needsCity, isOpen, setOpen]);
}

/** A Multi-city trip's hotel stay, prefilled with the first and last flight dates. */
export interface HotelStayProps {
  checkIn: Date | undefined;
  checkOut: Date | undefined;
  error?: string;
  onCheckInChange: (value: Date | undefined) => void;
  onCheckOutChange: (value: Date | undefined) => void;
}

export interface HotelPrefsSectionProps {
  isOpen: boolean;
  trackEnabled?: boolean;
  rooms: string;
  adultsPerRoom: string;
  /** The trip's travelers, to say when the rooms don't fit them. */
  travelers: string;
  city?: string;
  cityError?: string;
  roomSelectionMode: string;
  roomTypes: string[];
  views: string[];
  minStarRating: string;
  onToggle: () => void;
  onTrackEnabledChange?: (value: boolean) => void;
  /** The side's purchase: its record line and Undo replace the tracking switch. */
  purchase?: Purchase | null;
  onUndoPurchase?: (purchase: Purchase) => void;
  isUndoingPurchase?: boolean;
  onRoomsChange: (value: string) => void;
  onAdultsPerRoomChange: (value: string) => void;
  onCityChange?: (value: string) => void;
  onRoomSelectionModeChange: (value: string) => void;
  onRoomTypesChange: (value: string[]) => void;
  onViewsChange: (value: string[]) => void;
  onMinStarRatingChange: (value: string) => void;
  /** Check-in and Check-out, shown for Multi-city only. */
  stay?: HotelStayProps;
}

export function HotelPrefsSection({
  isOpen,
  trackEnabled = true,
  rooms,
  adultsPerRoom,
  travelers,
  city = "",
  cityError,
  roomSelectionMode,
  roomTypes,
  views,
  minStarRating,
  onToggle,
  onTrackEnabledChange = () => {},
  purchase = null,
  onUndoPurchase = () => {},
  isUndoingPurchase = false,
  onRoomsChange,
  onAdultsPerRoomChange,
  onCityChange = () => {},
  onRoomSelectionModeChange,
  onRoomTypesChange,
  onViewsChange,
  onMinStarRatingChange,
  stay,
}: HotelPrefsSectionProps) {
  const disabled = !trackEnabled;
  const fits = Number(rooms) * Number(adultsPerRoom);
  const tooSmall = trackEnabled && fits < Number(travelers);
  return (
    <CollapsibleSection
      title="Hotel Preferences"
      {...trackingBadge(purchase ? PURCHASE_COPY.hotel.chip : null, trackEnabled)}
      isOpen={isOpen}
      onToggle={onToggle}
    >
      {purchase ? (
        <PurchaseRecord purchase={purchase} onUndo={onUndoPurchase} isUndoing={isUndoingPurchase} />
      ) : (
        <div className={shared.toggleRow}>
          <Checkbox
            id="track-hotels"
            aria-labelledby="track-hotels-label"
            checked={trackEnabled}
            onCheckedChange={(v) => onTrackEnabledChange(v === true)}
          />
          <Label id="track-hotels-label" htmlFor="track-hotels" className={shared.toggleText}>
            Track Hotel Prices
          </Label>
        </div>
      )}
      <div
        className={shared.fieldStack}
        aria-disabled={disabled}
      >
        <div className={shared.field}>
          <Label htmlFor="hotel-city" className={shared.fieldLabel}>
            City
          </Label>
          <Input
            id="hotel-city"
            value={city}
            onChange={(e) => onCityChange(e.target.value)}
            placeholder="e.g., Downtown Orlando, Waikiki"
            disabled={disabled}
            aria-invalid={Boolean(cityError)}
          />
          {cityError && <span className={shared.fieldError} data-field-error>{cityError}</span>}
          <span className={shared.fieldHint}>
            Used instead of the destination airport when searching for hotels.
          </span>
        </div>
        {stay && (
          <div className={shared.field}>
            <div className={shared.gridTwo}>
              <div className={shared.field}>
                <span className={shared.fieldLabel}>
                  Check-in
                </span>
                <div role="group" aria-label="Check-in">
                  <DatePicker
                    date={stay.checkIn}
                    onSelect={stay.onCheckInChange}
                    placeholder="Select check-in"
                    disabled={disabled}
                  />
                </div>
              </div>
              <div className={shared.field}>
                <span className={shared.fieldLabel}>
                  Check-out
                </span>
                <div role="group" aria-label="Check-out">
                  <DatePicker
                    date={stay.checkOut}
                    onSelect={stay.onCheckOutChange}
                    placeholder="Select check-out"
                    fromDate={stay.checkIn}
                    defaultMonth={stay.checkOut ?? stay.checkIn}
                    disabled={disabled}
                  />
                </div>
              </div>
            </div>
            {stay.error && <span className={shared.fieldError} data-field-error>{stay.error}</span>}
          </div>
        )}
        <div className={shared.gridThree}>
          <div className={shared.field}>
            <Label className={shared.fieldLabel}>Rooms</Label>
            <Select value={rooms} onValueChange={onRoomsChange} disabled={disabled}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ROOM_COUNTS.map((n) => (
                  <SelectItem key={n} value={n.toString()}>
                    {n} {n === 1 ? "Room" : "Rooms"}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className={shared.field}>
            <Label className={shared.fieldLabel}>Adults per Room</Label>
            <Select
              value={adultsPerRoom}
              onValueChange={onAdultsPerRoomChange}
              disabled={disabled}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ADULTS_PER_ROOM_COUNTS.map((n) => (
                  <SelectItem key={n} value={n.toString()}>
                    {n} {n === 1 ? "Adult" : "Adults"}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className={shared.field}>
            <Label className={shared.fieldLabel}>Room Selection</Label>
            <Select
              value={roomSelectionMode}
              onValueChange={onRoomSelectionModeChange}
              disabled={disabled}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ROOM_SELECTION_MODES.map((m) => (
                  <SelectItem key={m.value} value={m.value}>
                    {m.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        {tooSmall && (
          <p role="status" className={shared.fieldWarning}>
            These rooms fit {fits} of your {travelers} travelers. Add a room, or more adults per room.
          </p>
        )}
        <div className={shared.gridTwo}>
          <div className={shared.field}>
            <Label className={shared.fieldLabel}>Preferred Room Types</Label>
            <TagInput
              tags={roomTypes}
              onTagsChange={onRoomTypesChange}
              placeholder="e.g., King, Suite, Studio"
              suggestions={ROOM_TYPES}
              id="room-types"
              disabled={disabled}
            />
          </div>
          <div className={shared.field}>
            <Label className={shared.fieldLabel}>Preferred Views</Label>
            <TagInput
              tags={views}
              onTagsChange={onViewsChange}
              placeholder="e.g., Ocean, City, Garden"
              suggestions={VIEW_TYPES}
              id="views"
              disabled={disabled}
            />
          </div>
        </div>
        <div className={shared.field}>
          <Label htmlFor="min-star-rating" className={shared.fieldLabel}>
            Minimum Star Rating
          </Label>
          <Select
            value={minStarRating}
            onValueChange={onMinStarRatingChange}
            disabled={disabled}
          >
            <SelectTrigger id="min-star-rating">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {MIN_STAR_RATINGS.map((option) => (
                <SelectItem key={option.value || "any"} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span className={shared.fieldHint}>
            Hotels below this star rating are excluded from tracking.
          </span>
        </div>
      </div>
    </CollapsibleSection>
  );
}
