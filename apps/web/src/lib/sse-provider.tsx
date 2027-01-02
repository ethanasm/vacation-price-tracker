"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { useAuth } from "../context/AuthContext";
import {
  useSSE,
  type PriceUpdateEvent,
  type SSEConnectionState,
  type UseSSEOptions,
} from "../hooks/use-sse";

/**
 * Context value for SSE provider
 */
export interface SSEContextValue {
  /**
   * Current connection state
   */
  connectionState: SSEConnectionState;
  /**
   * Whether currently connected
   */
  isConnected: boolean;
  /**
   * Recent price updates received
   */
  priceUpdates: PriceUpdateEvent[];
  /**
   * Last error encountered
   */
  error: Error | null;
  /**
   * Manually connect to SSE
   */
  connect: () => void;
  /**
   * Manually disconnect from SSE
   */
  disconnect: () => void;
  /**
   * Clear all stored price updates
   */
  clearUpdates: () => void;
  /**
   * Get the latest price update for a specific trip
   */
  getPriceUpdate: (tripId: string) => PriceUpdateEvent | undefined;
  /**
   * Hold back a trip's price toasts while its page shows the change itself.
   * Returns the call that ends it, a few seconds later so the update of a
   * check the page has already read stays quiet too.
   */
  muteTripToasts: (tripId: string) => () => void;
}

/** How long a trip's toasts stay held back after its page lets go. */
const UNMUTE_DELAY_MS = 10_000;

const SSEContext = createContext<SSEContextValue | null>(null);

/**
 * Props for SSEProvider component
 */
export interface SSEProviderProps {
  children: ReactNode;
  /**
   * Whether to show toast notifications for price updates
   * @default true
   */
  showToasts?: boolean;
  /**
   * Callback when a price update is received (after toast)
   */
  onPriceUpdate?: (update: PriceUpdateEvent) => void;
  /**
   * Callback when connection state changes
   */
  onConnectionStateChange?: (state: SSEConnectionState) => void;
  /**
   * Whether to auto-connect on mount
   * @default true
   */
  autoConnect?: boolean;
}

/**
 * Provider component for SSE real-time price updates.
 * Wraps the application to provide SSE connection state and price updates.
 *
 * @example
 * ```tsx
 * // In layout or providers
 * <SSEProvider showToasts onPriceUpdate={handleUpdate}>
 *   <App />
 * </SSEProvider>
 *
 * // In components
 * const { isConnected, priceUpdates } = useSSEContext();
 * ```
 */
export function SSEProvider({
  children,
  showToasts = true,
  onPriceUpdate,
  onConnectionStateChange,
  autoConnect = true,
}: SSEProviderProps) {
  // Track whether we've received the first "connected" event
  // Initial price updates sent right after connection shouldn't trigger toasts
  const hasConnectedRef = useRef(false);
  const initialSyncCompleteRef = useRef(false);

  // Holds on each trip's toasts, counted: one can start before the last has run out.
  const mutedTripsRef = useRef(new Map<string, number>());
  const muteTripToasts = useCallback((tripId: string) => {
    const muted = mutedTripsRef.current;
    muted.set(tripId, (muted.get(tripId) ?? 0) + 1);
    return () => {
      setTimeout(() => muted.set(tripId, (muted.get(tripId) ?? 1) - 1), UNMUTE_DELAY_MS);
    };
  }, []);

  const handleConnected = useCallback(() => {
    hasConnectedRef.current = true;
    // Allow a brief window for initial price updates to arrive without toasts
    // The backend sends all current prices right after "connected" event
    setTimeout(() => {
      initialSyncCompleteRef.current = true;
    }, 2000);
  }, []);

  const handlePriceUpdate = useCallback(
    (update: PriceUpdateEvent) => {
      // Only show toasts after initial sync is complete
      // This prevents toast spam on page load when SSE sends current prices
      const muted = (mutedTripsRef.current.get(update.trip_id) ?? 0) > 0;
      if (showToasts && initialSyncCompleteRef.current && !muted) {
        // Without a total (one side has no price) name the side that has one.
        const description = update.total_price
          ? `New total: $${update.total_price}`
          : update.flight_price
            ? `Flights: $${update.flight_price}, no trip total yet`
            : update.hotel_price
              ? `Hotel: $${update.hotel_price}, no trip total yet`
              : "No trip total yet";
        toast.success(`Price updated for ${update.trip_name}`, {
          description,
          duration: 4000,
        });
      }
      onPriceUpdate?.(update);
    },
    [showToasts, onPriceUpdate]
  );

  const handleConnectionStateChange = useCallback(
    (state: SSEConnectionState) => {
      if (state === "error" && showToasts) {
        toast.error("Real-time updates disconnected", {
          description: "Price updates may be delayed",
          duration: 5000,
        });
      }
      // Reset initial sync tracking on disconnect so reconnects work correctly
      if (state === "disconnected") {
        hasConnectedRef.current = false;
        initialSyncCompleteRef.current = false;
      }
      onConnectionStateChange?.(state);
    },
    [showToasts, onConnectionStateChange]
  );

  // Defer auto-connect to an effect below: useSSE's auto-connect only runs once
  // on mount, so if autoConnect flips from false (auth loading) to true we'd
  // never connect. Handle the transition imperatively with connect/disconnect.
  const { isAuthenticated, user } = useAuth();
  // A locked account has no live updates to miss, so it gets no "disconnected" notice.
  const listens = isAuthenticated && !user?.locked;
  const sseOptions: UseSSEOptions = useMemo(
    () => ({
      autoConnect: false,
      onConnected: handleConnected,
      onPriceUpdate: handlePriceUpdate,
      onConnectionStateChange: handleConnectionStateChange,
    }),
    [handleConnected, handlePriceUpdate, handleConnectionStateChange]
  );

  const {
    connectionState,
    isConnected,
    priceUpdates,
    error,
    connect,
    disconnect,
    clearUpdates,
  } = useSSE(sseOptions);

  useEffect(() => {
    if (!autoConnect) return;
    if (listens) {
      connect();
    } else {
      disconnect();
    }
  }, [autoConnect, listens, connect, disconnect]);

  const getPriceUpdate = useCallback(
    (tripId: string) => {
      return priceUpdates.find((u) => u.trip_id === tripId);
    },
    [priceUpdates]
  );

  const contextValue = useMemo<SSEContextValue>(
    () => ({
      connectionState,
      isConnected,
      priceUpdates,
      error,
      connect,
      disconnect,
      clearUpdates,
      getPriceUpdate,
      muteTripToasts,
    }),
    [
      connectionState,
      isConnected,
      priceUpdates,
      error,
      connect,
      disconnect,
      clearUpdates,
      getPriceUpdate,
      muteTripToasts,
    ]
  );

  return <SSEContext.Provider value={contextValue}>{children}</SSEContext.Provider>;
}

/**
 * Hook to access SSE context.
 * Must be used within an SSEProvider.
 *
 * @example
 * ```tsx
 * const { isConnected, priceUpdates, getPriceUpdate } = useSSEContext();
 *
 * // Get latest price for a specific trip
 * const tripPrice = getPriceUpdate(tripId);
 * ```
 */
export function useSSEContext(): SSEContextValue {
  const context = useContext(SSEContext);

  if (!context) {
    throw new Error("useSSEContext must be used within an SSEProvider");
  }

  return context;
}

/**
 * Optional hook that returns null if used outside provider.
 * Useful for components that may or may not be within a provider.
 */
export function useSSEContextOptional(): SSEContextValue | null {
  return useContext(SSEContext);
}
