"use client";

import { useState } from "react";
import { addDays } from "date-fns";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Segmented } from "../ui/segmented";
import { DatePicker } from "../ui/date-picker";
import { DateRangePicker } from "../ui/date-range-picker";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { TRAVELER_COUNTS } from "./constants";
import { AirportAutocomplete, type Location } from "./airport-autocomplete";
import { FlightLegsSection } from "./flight-legs-section";
import type { TripFormErrors, TripFormLeg, TripType } from "./types";
import styles from "./form-section.module.css";

export interface TripDetailsSectionProps {
  name: string;
  originAirport: string;
  destinationCode: string;
  isRoundTrip: boolean;
  departDate: Date | undefined;
  returnDate: Date | undefined;
  adults: string;
  errors: TripFormErrors;
  onNameChange: (value: string) => void;
  onOriginAirportChange: (value: string) => void;
  onDestinationCodeChange: (value: string) => void;
  onOriginAirportBlur?: () => void;
  onDestinationCodeBlur?: () => void;
  onIsRoundTripChange: (value: boolean) => void;
  onDepartDateChange: (value: Date | undefined) => void;
  onReturnDateChange: (value: Date | undefined) => void;
  onAdultsChange: (value: string) => void;
  searchLocations: (query: string) => Location[];
  /** Which of the trip's flights have a pick (edit page): changing one clears it. */
  pickedLegs?: { departure: boolean; return: boolean };
  /** Offer Multi-city as a third trip type (the multi_city_trips flag; never in chat). */
  allowMultiCity: boolean;
  /** The trip type; without it the switch follows isRoundTrip. */
  tripType?: TripType;
  /** Called with the chosen type; without it the switch calls onIsRoundTripChange. */
  onTripTypeChange?: (value: TripType) => void;
  /** The Multi-city rows and their handlers. */
  legs?: TripFormLeg[];
  /** Positions of saved Multi-city flights that have a pick (edit page). */
  pickedPositions?: number[];
  onLegChange?: (index: number, leg: TripFormLeg) => void;
  onLegBlur?: (index: number) => void;
  onAddLeg?: () => void;
  onRemoveLeg?: (index: number) => void;
}

const noop = () => {};

type EditedField = "origin" | "destination" | "depart" | "return";

const CLEARS_PICK = "Changing this flight clears your pick";

export function TripDetailsSection({
  name,
  originAirport,
  destinationCode,
  isRoundTrip,
  departDate,
  returnDate,
  adults,
  errors,
  onNameChange,
  onOriginAirportChange,
  onDestinationCodeChange,
  onOriginAirportBlur,
  onDestinationCodeBlur,
  onIsRoundTripChange,
  onDepartDateChange,
  onReturnDateChange,
  onAdultsChange,
  searchLocations,
  pickedLegs,
  allowMultiCity,
  tripType,
  onTripTypeChange,
  legs = [],
  pickedPositions = [],
  onLegChange = noop,
  onLegBlur,
  onAddLeg = noop,
  onRemoveLeg = noop,
}: TripDetailsSectionProps) {
  const type: TripType = tripType ?? (isRoundTrip ? "round_trip" : "one_way");
  const multiCity = type === "multi_city";
  const typeOptions: { value: TripType; label: string }[] = [
    { value: "round_trip", label: "Round trip" },
    { value: "one_way", label: "One-way" },
  ];
  // A trip already Multi-city keeps the option, so the switch shows what it is.
  if (allowMultiCity || multiCity) typeOptions.push({ value: "multi_city", label: "Multi-city" });
  const changeType = (value: TripType) => {
    if (onTripTypeChange) onTripTypeChange(value);
    else onIsRoundTripChange(value === "round_trip");
  };
  const today = new Date();
  const maxDate = addDays(today, 359);
  const [edited, setEdited] = useState<ReadonlySet<EditedField>>(new Set());
  const markEdited = (field: EditedField) =>
    setEdited((current) => (current.has(field) ? current : new Set(current).add(field)));
  // An airport is on both flights of a round trip; a date on one.
  const anyPicked = Boolean(pickedLegs?.departure || pickedLegs?.return);
  const clearsPick = (field: EditedField): boolean => {
    if (!edited.has(field)) return false;
    if (field === "depart") return Boolean(pickedLegs?.departure);
    if (field === "return") return Boolean(pickedLegs?.return);
    return anyPicked;
  };
  const pickNote = (field: EditedField) =>
    clearsPick(field) ? <span className="text-[13px] text-[var(--wf-muted)]">{CLEARS_PICK}</span> : null;

  const departError = errors.departDate ? (
    <span className={styles.fieldError} data-field-error>
      {errors.departDate}
    </span>
  ) : null;

  return (
    <section className={styles.section}>
      <div className={styles.sectionHeader}>
        <h2 className={styles.sectionTitle}>Trip Details</h2>
      </div>
      <div className={styles.sectionContent}>
        {/* A block of its own so the switch is as wide as its buttons. */}
        <div>
          <Segmented label="Trip type" value={type} options={typeOptions} onChange={changeType} />
        </div>

        {multiCity ? (
          <FlightLegsSection
            legs={legs}
            errors={errors.legs}
            pickedPositions={pickedPositions}
            onChange={onLegChange}
            onBlur={onLegBlur}
            onAdd={onAddLeg}
            onRemove={onRemoveLeg}
            searchLocations={searchLocations}
          />
        ) : (
          <>
          {/* Airports */}
          <div className={styles.gridTwo}>
            <div className={styles.field}>
              <Label className={styles.fieldLabel} htmlFor="origin">
                From (Airport)
              </Label>
              <AirportAutocomplete
                id="origin"
                value={originAirport}
                onChange={(value) => {
                  markEdited("origin");
                  onOriginAirportChange(value);
                }}
                onBlur={onOriginAirportBlur}
                placeholder="Search airports..."
                icon="departure"
                searchLocations={searchLocations}
              />
              <span
                className={`${styles.fieldError} ${styles.fieldErrorReserved}`}
                data-field-error
                data-empty={!errors.originAirport}
              >
                {errors.originAirport ?? "\u00a0"}
              </span>
              {pickNote("origin")}
            </div>
            <div className={styles.field}>
              <Label className={styles.fieldLabel} htmlFor="destination">
                To (Airport)
              </Label>
              <AirportAutocomplete
                id="destination"
                value={destinationCode}
                onChange={(value) => {
                  markEdited("destination");
                  onDestinationCodeChange(value);
                }}
                onBlur={onDestinationCodeBlur}
                placeholder="Search airports..."
                icon="arrival"
                searchLocations={searchLocations}
              />
              <span
                className={`${styles.fieldError} ${styles.fieldErrorReserved}`}
                data-field-error
                data-empty={!errors.destinationCode}
              >
                {errors.destinationCode ?? "\u00a0"}
              </span>
              {pickNote("destination")}
            </div>
          </div>

          {/* Dates */}
          {isRoundTrip ? (
            <DateRangePicker
              depart={departDate}
              returns={returnDate}
              onDepartChange={(value) => {
                markEdited("depart");
                onDepartDateChange(value);
              }}
              onReturnChange={(value) => {
                markEdited("return");
                onReturnDateChange(value);
              }}
              fromDate={today}
              toDate={maxDate}
              departNote={
                <>
                  {departError}
                  {pickNote("depart")}
                </>
              }
              returnNote={
                <>
                  {errors.returnDate && (
                    <span className={styles.fieldError} data-field-error>
                      {errors.returnDate}
                    </span>
                  )}
                  {pickNote("return")}
                </>
              }
              className={styles.gridTwo}
              fieldClassName={styles.field}
              labelClassName={styles.fieldLabel}
              hintClassName={styles.fieldHint}
            />
          ) : (
            <div className={styles.gridTwo}>
              <div className={styles.field}>
                <Label className={styles.fieldLabel}>Departure Date</Label>
                <DatePicker
                  date={departDate}
                  onSelect={(value) => {
                    markEdited("depart");
                    onDepartDateChange(value);
                  }}
                  placeholder="Select departure"
                  fromDate={today}
                  toDate={maxDate}
                />
                {departError}
                {pickNote("depart")}
              </div>
            </div>
          )}
          </>
        )}

        {/* Travelers */}
        <div className={styles.gridTwo}>
          <div className={styles.field}>
            <Label className={styles.fieldLabel}>Number of Travelers</Label>
            <Select value={adults} onValueChange={onAdultsChange}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TRAVELER_COUNTS.map((n) => (
                  <SelectItem key={n} value={n.toString()}>
                    {n} {n === 1 ? "Adult" : "Adults"}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {/* Trip Name */}
        <div className={styles.field}>
          <Label className={styles.fieldLabel} htmlFor="name">
            Trip Name
          </Label>
          <Input
            id="name"
            placeholder="e.g., Summer Hawaii Vacation"
            value={name}
            onChange={(e) => onNameChange(e.target.value)}
            maxLength={100}
          />
          {errors.name && (
            <span className={styles.fieldError} data-field-error>{errors.name}</span>
          )}
        </div>
      </div>
    </section>
  );
}
