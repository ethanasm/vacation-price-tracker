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
  /** Multi-city trips and per-flight picks. Every switch is false until loaded, and a later failed read keeps the last answer. */
  multiCityTrips: boolean;
  /** The redesigned trip page. */
  tripDetailV2: boolean;
  /** Saving a booked hotel's cancellation deadline. */
  cancellationReminders: boolean;
  /** The Best Week Finder and Nearby Dates. */
  compareWeeks: boolean;
  /** The redesigned trips list, and reviewing prices before tracking. */
  journeysV2: boolean;
  /** The server has answered. Until then no page knows its design, so it shows `PageWait`. */
  ready: boolean;
  /** It was asked and hasn't answered. Asked again by itself. */
  failed: boolean;
  refresh: () => Promise<void>;
}

const FIRST_RETRY_MS = 1_000;
const RETRY_MS = 15_000;

/** Without a provider nothing is being asked: every switch is off. */
const OFF: FeaturesContextType = {
  multiCityTrips: false,
  tripDetailV2: false,
  cancellationReminders: false,
  compareWeeks: false,
  journeysV2: false,
  ready: true,
  failed: false,
  refresh: async () => {},
};

const FeaturesContext = createContext<FeaturesContextType>(OFF);

/** The server flags that decide which screens show. Fetched once per sign-in, and again after a failed read. */
export function FeaturesProvider({ children }: Readonly<{ children: ReactNode }>) {
  const { isAuthenticated, refreshUser } = useAuth();
  const [multiCityTrips, setMultiCityTrips] = useState(false);
  const [tripDetailV2, setTripDetailV2] = useState(false);
  const [cancellationReminders, setCancellationReminders] = useState(false);
  const [compareWeeks, setCompareWeeks] = useState(false);
  const [journeysV2, setJourneysV2] = useState(false);
  const [ready, setReady] = useState(false);
  const [failures, setFailures] = useState(0);

  const refresh = useCallback(async () => {
    // Nobody is known to ask for yet. Once the account is, the effect below asks.
    if (!isAuthenticated) {
      await refreshUser();
      return;
    }
    try {
      const features = await api.features.get();
      setMultiCityTrips(features.multi_city_trips);
      setTripDetailV2(features.trip_detail_v2);
      setCancellationReminders(features.hotel_cancellation_reminders);
      setCompareWeeks(features.compare_weeks);
      setJourneysV2(features.journeys_v2);
      setFailures(0);
      setReady(true);
    } catch {
      setFailures((count) => count + 1);
    }
  }, [isAuthenticated, refreshUser]);

  useEffect(() => {
    if (isAuthenticated) void refresh();
  }, [isAuthenticated, refresh]);

  // Pages wait for the first answer, so keep asking after a failed read, soon at first.
  useEffect(() => {
    if (!isAuthenticated || failures === 0) return;
    const timer = setTimeout(() => void refresh(), Math.min(RETRY_MS, FIRST_RETRY_MS * 2 ** (failures - 1)));
    return () => clearTimeout(timer);
  }, [isAuthenticated, failures, refresh]);

  const failed = !ready && failures > 0;
  const value = useMemo(
    () => ({ multiCityTrips, tripDetailV2, cancellationReminders, compareWeeks, journeysV2, ready, failed, refresh }),
    [multiCityTrips, tripDetailV2, cancellationReminders, compareWeeks, journeysV2, ready, failed, refresh],
  );
  return <FeaturesContext.Provider value={value}>{children}</FeaturesContext.Provider>;
}

export function useFeatures(): FeaturesContextType {
  return useContext(FeaturesContext);
}
