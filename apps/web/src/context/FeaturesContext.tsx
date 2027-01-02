"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useAuth } from "./AuthContext";
import { api } from "../lib/api";

interface FeaturesContextType {
  /** Multi-city trips and per-flight picks. False until loaded; a failed read keeps the last answer. */
  multiCityTrips: boolean;
  /** The redesigned trip page. */
  tripDetailV2: boolean;
  /** Saving a booked hotel's cancellation deadline. */
  cancellationReminders: boolean;
  /** The Best Week Finder and Nearby Dates. */
  compareWeeks: boolean;
  ready: boolean;
  refresh: () => Promise<void>;
}

const RETRY_MS = 15_000;

const OFF: FeaturesContextType = {
  multiCityTrips: false,
  tripDetailV2: false,
  cancellationReminders: false,
  compareWeeks: false,
  ready: false,
  refresh: async () => {},
};

const FeaturesContext = createContext<FeaturesContextType>(OFF);

/** The server flags that decide which screens show. Fetched once per sign-in, and again after a failed read. */
export function FeaturesProvider({ children }: Readonly<{ children: ReactNode }>) {
  const { isAuthenticated } = useAuth();
  const [multiCityTrips, setMultiCityTrips] = useState(false);
  const [tripDetailV2, setTripDetailV2] = useState(false);
  const [cancellationReminders, setCancellationReminders] = useState(false);
  const [compareWeeks, setCompareWeeks] = useState(false);
  const [ready, setReady] = useState(false);
  const [failures, setFailures] = useState(0);

  const refresh = useCallback(async () => {
    try {
      const features = await api.features.get();
      setMultiCityTrips(features.multi_city_trips);
      setTripDetailV2(features.trip_detail_v2);
      setCancellationReminders(features.hotel_cancellation_reminders);
      setCompareWeeks(features.compare_weeks);
      setFailures(0);
    } catch {
      setFailures((count) => count + 1);
    } finally {
      setReady(true);
    }
  }, []);

  useEffect(() => {
    if (isAuthenticated) void refresh();
  }, [isAuthenticated, refresh]);

  // Without the answer a multi-city trip shows the wrong route, so keep asking after a failed read.
  useEffect(() => {
    if (!isAuthenticated || failures === 0) return;
    const timer = setTimeout(() => void refresh(), RETRY_MS);
    return () => clearTimeout(timer);
  }, [isAuthenticated, failures, refresh]);

  const value = useMemo(
    () => ({ multiCityTrips, tripDetailV2, cancellationReminders, compareWeeks, ready, refresh }),
    [multiCityTrips, tripDetailV2, cancellationReminders, compareWeeks, ready, refresh],
  );
  return <FeaturesContext.Provider value={value}>{children}</FeaturesContext.Provider>;
}

export function useFeatures(): FeaturesContextType {
  return useContext(FeaturesContext);
}
