"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import { Plane, MapPin } from "lucide-react";
import { Input } from "../ui/input";
import { Pictogram } from "../ui/pictogram";
import { findAirportByCode, type LocationResult } from "../../lib/airport-search";
import styles from "./airport-autocomplete.module.css";

// Re-export LocationResult as Location for backward compatibility
export type Location = LocationResult;

export interface AirportAutocompleteProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  onSelect?: (location: Location) => void;
  onBlur?: () => void;
  placeholder?: string;
  icon?: "departure" | "arrival";
  searchLocations: (query: string) => Location[];
  disabled?: boolean;
}

export function AirportAutocomplete({
  id,
  value,
  onChange,
  onSelect,
  onBlur,
  placeholder = "Search airports...",
  icon = "departure",
  searchLocations,
  disabled = false,
}: AirportAutocompleteProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [results, setResults] = useState<Location[]>([]);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Whether what's in the field was typed as a search, rather than picked or filled in.
  const searched = useRef(false);

  // The airport a full code stands for, said under the field once the list is closed.
  const picked = isOpen ? null : findAirportByCode(value);

  const dropdown = icon === "arrival" ? `${styles.dropdown} ${styles.dropdownEnd}` : styles.dropdown;

  // Search immediately (static data, no network delay)
  const search = useCallback(
    (query: string) => {
      if (query.length < 2) {
        setResults([]);
        setIsOpen(false);
        return;
      }

      const locations = searchLocations(query);
      setResults(locations);
      setIsOpen(true);
      setHighlightedIndex(-1);
    },
    [searchLocations]
  );

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newValue = e.target.value;
    onChange(newValue);
    searched.current = true;
    search(newValue);
  };

  const handleSelect = (location: Location) => {
    onChange(location.code);
    onSelect?.(location);
    setIsOpen(false);
    setResults([]);
    searched.current = false;
    inputRef.current?.blur();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!isOpen) return;

    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        setHighlightedIndex((prev) =>
          prev < results.length - 1 ? prev + 1 : prev
        );
        break;
      case "ArrowUp":
        e.preventDefault();
        setHighlightedIndex((prev) => (prev > 0 ? prev - 1 : prev));
        break;
      case "Enter":
        e.preventDefault();
        if (highlightedIndex >= 0 && highlightedIndex < results.length) {
          handleSelect(results[highlightedIndex]);
        }
        break;
      case "Escape":
        setIsOpen(false);
        break;
    }
  };

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  return (
    <div
      className={styles.container}
      ref={containerRef}
      onBlur={(event) => {
        // Tabbing on closes the list; focus moving into it does not.
        const next = event.relatedTarget;
        if (next && !event.currentTarget.contains(next)) setIsOpen(false);
      }}
    >
      <div className={styles.inputWrapper}>
        <Plane
          className={styles.inputIcon}
          style={icon === "arrival" ? { transform: "translateY(-50%) rotate(90deg)" } : undefined}
        />
        <Input
          ref={inputRef}
          id={id}
          value={value}
          onChange={handleInputChange}
          onKeyDown={handleKeyDown}
          onFocus={() => {
            // A picked airport has nothing left to choose; a search that failed says so again.
            if (value.length >= 2 && searched.current) setIsOpen(true);
          }}
          aria-describedby={picked ? `${id}-airport` : undefined}
          onBlur={onBlur}
          placeholder={placeholder}
          disabled={disabled}
          className={styles.input}
          autoComplete="off"
        />
      </div>

      {picked && (
        <p id={`${id}-airport`} className={styles.picked}>
          {picked.name}
        </p>
      )}

      {/* Always there, so screen readers announce the text when it comes. */}
      <p role="status" className={isOpen && results.length === 0 ? `${dropdown} ${styles.empty}` : "sr-only"}>
        {isOpen && results.length === 0 ? "No airport found. Try a city or an airport code." : ""}
      </p>

      {isOpen && results.length > 0 && (
        <div className={dropdown}>
          {results.map((location, index) => (
            <button
              key={`${location.code}-${location.type}`}
              type="button"
              className={`${styles.option} ${
                index === highlightedIndex ? styles.optionHighlighted : ""
              }`}
              onClick={() => handleSelect(location)}
              onMouseEnter={() => setHighlightedIndex(index)}
            >
              <Pictogram
                icon={location.type === "AIRPORT" ? Plane : MapPin}
                tone={index === highlightedIndex ? "sign" : "mute"}
                size="sm"
              />
              <div className={styles.optionContent}>
                <div className={styles.optionMain}>
                  <span className={styles.optionCode}>{location.code}</span>
                  <span className={styles.optionName}>{location.name}</span>
                </div>
                <div className={styles.optionSub}>
                  {location.city}, {location.country}
                </div>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
