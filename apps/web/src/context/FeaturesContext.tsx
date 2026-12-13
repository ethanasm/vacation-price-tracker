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
  /** Multi-city trips and per-flight picks. False until loaded, and on a failed load. */
  multiCityTrips: boolean;
  ready: boolean;
  refresh: () => Promise<void>;
}

const OFF: FeaturesContextType = {
  multiCityTrips: false,
  ready: false,
  refresh: async () => {},
};

const FeaturesContext = createContext<FeaturesContextType>(OFF);

/** The server flags that decide which screens show. Fetched once per sign-in. */
export function FeaturesProvider({ children }: Readonly<{ children: ReactNode }>) {
  const { isAuthenticated } = useAuth();
  const [multiCityTrips, setMultiCityTrips] = useState(false);
  const [ready, setReady] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const features = await api.features.get();
      setMultiCityTrips(features.multi_city_trips);
    } catch {
      setMultiCityTrips(false);
    } finally {
      setReady(true);
    }
  }, []);

  useEffect(() => {
    if (isAuthenticated) void refresh();
  }, [isAuthenticated, refresh]);

  const value = useMemo(() => ({ multiCityTrips, ready, refresh }), [multiCityTrips, ready, refresh]);
  return <FeaturesContext.Provider value={value}>{children}</FeaturesContext.Provider>;
}

export function useFeatures(): FeaturesContextType {
  return useContext(FeaturesContext);
}
