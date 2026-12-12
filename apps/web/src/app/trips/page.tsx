"use client";

import { useState, useCallback, useRef, useEffect, useMemo } from "react";

import { RefreshCw, Plane, AlertCircle, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { toast } from "sonner";
import { Button } from "../../components/ui/button";
import { Badge } from "../../components/ui/badge";
import { Skeleton } from "../../components/ui/skeleton";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "../../components/ui/alert-dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../components/ui/table";
import { formatPrice, formatShortDate, formatTimestamp } from "@/lib/format";
import { api, ApiError, type Purchase, type TripResponse } from "@/lib/api";
import { PURCHASE_COPY, PURCHASE_KINDS, bookedLine, nothingLeftToTrack, purchaseOf } from "@/lib/purchases";
import { logClientEvent, errorMessage } from "@/lib/telemetry";
import { TripRowContextMenu, TripRowKebab } from "@/components/trip-row-actions";
import { ChatPanel } from "@/components/chat/chat-panel";
import { ChatProvider, useChatContext } from "@/lib/chat-provider";
import type { ToolResult } from "@/lib/chat-types";
import type { TripPayload } from "@/components/trip-form";
import { ChatToggle, useChatExpanded, FloatingChatToggle } from "@/components/dashboard/chat-toggle";
import { useSSE, type PriceUpdateEvent } from "@/hooks/use-sse";
import { ElicitationDrawer } from "@/components/chat/elicitation-drawer";
import { InsightsColumn, type InsightsListState } from "@/components/insights/insights-column";
import { SignBand } from "@/components/shell/sign-band";
import styles from "./page.module.css";

const REFRESH_POLL_INTERVAL = 2000; // Poll every 2 seconds

/** Mapping of tool call ID to trip ID for pending refresh indicators */
interface PendingRefresh {
  toolCallId: string;
  tripId: string;
}

type DisplayStatus = "ACTIVE" | "PAUSED" | "ERROR" | "EXPIRED";

/**
 * Convert API trip data to display format.
 * The API returns prices as strings and status in lowercase.
 */
interface DisplayTrip {
  id: string;
  name: string;
  origin_airport: string;
  destination_code: string;
  depart_date: string;
  return_date: string | null;
  is_round_trip: boolean;
  status: DisplayStatus;
  total_price: number | null;
  /** Last price refresh; null until the first refresh lands. */
  updated_at: string | null;
  /** Bought sides; the total covers only what is still tracked. */
  purchases: Purchase[];
  /** Every side bought or never tracked: show what was paid, not a price. */
  all_booked: boolean;
}

function mapApiTripToDisplayTrip(trip: TripResponse): DisplayTrip {
  // Infer is_round_trip from return_date: if return_date exists and is non-empty, it's a round trip
  const isRoundTrip = Boolean(trip.return_date && trip.return_date.trim() !== "");
  const purchases = trip.purchases ?? [];

  return {
    id: trip.id,
    name: trip.name,
    origin_airport: trip.origin_airport,
    destination_code: trip.destination_code,
    depart_date: trip.depart_date,
    return_date: trip.return_date || null,
    is_round_trip: isRoundTrip,
    status: trip.status.toUpperCase() as DisplayStatus,
    total_price: trip.total_price ? Number.parseFloat(trip.total_price) : null,
    updated_at: trip.last_refreshed || null,
    purchases,
    all_booked: nothingLeftToTrack(trip),
  };
}

/** `Flights bought` / `Hotel booked` chips beside the trip name. */
function PurchaseChips({ trip }: { trip: DisplayTrip }) {
  return (
    <>
      {PURCHASE_KINDS.filter((kind) => purchaseOf(trip.purchases, kind) !== null).map((kind) => (
        <Badge key={kind} variant="outline">
          {PURCHASE_COPY[kind].chip}
        </Badge>
      ))}
    </>
  );
}

/** The trip's total, or what was paid once nothing is left to track. */
function tripTotalText(trip: DisplayTrip): string {
  return trip.all_booked ? bookedLine(trip.purchases) : formatPrice(trip.total_price);
}

/** Most recent refresh across all trips, or null if none has refreshed yet. */
function latestRefresh(trips: DisplayTrip[]): string | null {
  let latest: string | null = null;
  let latestMs = Number.NEGATIVE_INFINITY;
  for (const trip of trips) {
    const ms = trip.updated_at ? Date.parse(trip.updated_at) : Number.NaN;
    if (Number.isFinite(ms) && ms > latestMs) {
      latest = trip.updated_at;
      latestMs = ms;
    }
  }
  return latest;
}

/**
 * Prices refresh daily, so an active trip with no refresh for longer than a
 * day (plus slack for the run itself) is stuck. A failing nightly refresh
 * leaves the trip ACTIVE, so this is the only signal the dashboard has.
 */
const STALE_AFTER_MS = 26 * 60 * 60 * 1000;

function isStale(updatedAt: string | null, now = Date.now()): boolean {
  if (!updatedAt) return false; // never refreshed yet: a new trip, not a stuck one
  const ms = Date.parse(updatedAt);
  return Number.isFinite(ms) && now - ms > STALE_AFTER_MS;
}

/**
 * Tracks whether a CSS media query currently matches.
 * SSR/jsdom-safe: returns `false` when `window.matchMedia` is unavailable, so the
 * default (desktop) table view renders on the server and in tests.
 */
function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    onChange();
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [query]);

  return matches;
}

function getStatusVariant(
  status: DisplayStatus
): "active" | "paused" | "stop" {
  switch (status) {
    case "ACTIVE":
      return "active";
    case "ERROR":
      return "stop";
    default:
      return "paused"; // PAUSED, EXPIRED
  }
}

/**
 * Chip shown next to the trip name. Active is the normal state, so a healthy
 * active trip gets no chip: only paused, errored or expired trips, and active
 * ones whose prices have gone stale, call attention to themselves.
 */
function StatusChip({ trip }: { trip: DisplayTrip }) {
  if (trip.status !== "ACTIVE") {
    return <Badge variant={getStatusVariant(trip.status)}>{trip.status}</Badge>;
  }
  if (isStale(trip.updated_at)) {
    return (
      <Badge
        variant="paused"
        title={`Prices last refreshed ${formatTimestamp(trip.updated_at as string).toLowerCase()}`}
      >
        STALE
      </Badge>
    );
  }
  return null;
}

function TripTableSkeleton() {
  return (
    <>
      {[1, 2, 3].map((i) => (
        <TableRow key={i} className={styles.skeletonRow}>
          <TableCell>
            <Skeleton className="h-4 w-32" />
          </TableCell>
          <TableCell>
            <Skeleton className="h-4 w-24" />
          </TableCell>
          <TableCell>
            <Skeleton className="h-4 w-28" />
          </TableCell>
          <TableCell>
            <Skeleton className="ml-auto h-4 w-16" />
          </TableCell>
          <TableCell>
            <Skeleton className="h-8 w-8 rounded" />
          </TableCell>
        </TableRow>
      ))}
    </>
  );
}

function EmptyState() {
  return (
    <div className={styles.emptyState}>
      <Plane className={styles.emptyIcon} />
      <h3 className={styles.emptyTitle}>No trips yet</h3>
      <p className={styles.emptyText}>
        Create your first trip to start tracking prices.
      </p>
    </div>
  );
}

interface FailedStateProps {
  onRetry: () => void;
}

function FailedState({ onRetry }: FailedStateProps) {
  return (
    <div className={styles.failedState}>
      <AlertCircle className={styles.failedIcon} />
      <h3 className={styles.failedTitle}>Failed to load trips</h3>
      <p className={styles.failedText}>
        We couldn&apos;t fetch your trips. Please try again.
      </p>
      <Button variant="outline" size="sm" onClick={onRetry}>
        <RefreshCw className="h-4 w-4 mr-2" />
        Retry
      </Button>
    </div>
  );
}

interface ChatPanelWithElicitationProps {
  showCloseButton: boolean;
  onClose: () => void;
  onTripCreated: () => void;
}

/**
 * Wrapper component that renders both ChatPanel and ElicitationDrawer.
 * Must be a child of ChatProvider to access context values.
 */
function ChatPanelWithElicitation({
  showCloseButton,
  onClose,
  onTripCreated,
}: ChatPanelWithElicitationProps) {
  const {
    threadId,
    pendingElicitation,
    setPendingElicitation,
    processElicitationResponse,
  } = useChatContext();

  // Handle elicitation form completion
  const handleElicitationComplete = useCallback(async (
    toolCallId: string,
    data: TripPayload
  ) => {
    if (!threadId) {
      console.error("[ChatPanelWithElicitation] Cannot submit elicitation: no thread ID");
      toast.error("Cannot complete form", {
        description: "Chat session not found. Please try again.",
      });
      setPendingElicitation(null);
      return;
    }

    if (!pendingElicitation) {
      console.error("[ChatPanelWithElicitation] No pending elicitation found");
      return;
    }

    try {
      // Submit the elicitation to the backend
      // The backend will execute the tool and return a streaming response
      const response = await api.chat.submitElicitation(
        toolCallId,
        threadId,
        pendingElicitation.tool_name,
        data as unknown as Record<string, unknown>
      );

      // Clear the pending elicitation
      setPendingElicitation(null);

      // Process the streaming response through the chat context
      // This updates the chat messages with the assistant's response
      const { tripId } = await processElicitationResponse(response);

      // Show success toast
      toast.success(`Trip "${data.name}" created`, {
        description: tripId ? "Fetching initial prices..." : "Trip created successfully",
      });

      // Notify parent to refresh trips
      onTripCreated();

      // Trigger price refresh if we got a trip_id
      if (tripId) {
        try {
          await api.trips.refresh(tripId);
        } catch (refreshErr) {
          console.error("[ChatPanelWithElicitation] Failed to trigger price refresh:", refreshErr);
          // Don't show error toast - the trip was created successfully
        }
      }
    } catch (err) {
      console.error("[ChatPanelWithElicitation] Elicitation submission failed:", err);
      logClientEvent("elicitation.submit.failed", {
        message: errorMessage(err),
        level: "error",
        context: { status: err instanceof ApiError ? err.status : undefined },
      });
      if (err instanceof ApiError) {
        toast.error("Failed to create trip", {
          description: err.detail,
        });
      } else {
        toast.error("Failed to create trip", {
          description: "An unexpected error occurred. Please try again.",
        });
      }
    }
  }, [threadId, pendingElicitation, setPendingElicitation, processElicitationResponse, onTripCreated]);

  // Handle elicitation cancellation
  const handleElicitationCancel = useCallback(() => {
    setPendingElicitation(null);
  }, [setPendingElicitation]);

  return (
    <>
      <ChatPanel
        showCloseButton={showCloseButton}
        onClose={onClose}
      />
      <ElicitationDrawer
        elicitation={pendingElicitation}
        onComplete={handleElicitationComplete}
        onCancel={handleElicitationCancel}
      />
    </>
  );
}

export default function DashboardPage() {
  const [trips, setTrips] = useState<DisplayTrip[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [refreshProgress, setRefreshProgress] = useState<{
    total: number;
    completed: number;
    failed: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isDeletingAll, setIsDeletingAll] = useState(false);
  const pollIntervalRef = useRef<NodeJS.Timeout | null>(null);

  // The insights column refetches when this changes (it debounces bursts).
  // Bumped whenever trip data may have moved: a list reload, a price update,
  // a deleted trip, a status change, a finished single-trip refresh.
  const [insightsVersion, setInsightsVersion] = useState(0);
  const bumpInsights = useCallback(() => setInsightsVersion((v) => v + 1), []);
  // The column loads on mount, alongside the list; only later list loads bump it.
  const tripsRequestedRef = useRef(false);
  // A refresh-all sends an SSE update per trip, seconds apart; each would refetch the
  // insights (a model call). While it runs only its completion reload bumps.
  const refreshAllActiveRef = useRef(false);

  // Track pending refresh tool calls: tool call ID → trip ID
  const [pendingRefreshes, setPendingRefreshes] = useState<PendingRefresh[]>([]);

  // Derive a Set of pending tool call IDs for passing to ChatProvider
  const pendingRefreshIds = useMemo(
    () => new Set(pendingRefreshes.map((p) => p.toolCallId)),
    [pendingRefreshes]
  );

  // Chat starts collapsed on every new visit; opening it is remembered for
  // the browser tab only (sessionStorage).
  const { isExpanded: isChatExpanded, setExpanded: setChatExpanded, isHydrated } = useChatExpanded();

  // Below 820px the table is swapped for a stacked card list.
  const isCompact = useMediaQuery("(max-width: 820px)");

  // Shown once in the table footer instead of an Updated column on every row.
  const lastRefreshed = useMemo(() => latestRefresh(trips), [trips]);

  // Handle SSE price updates - update trip table when new prices arrive
  const handlePriceUpdate = useCallback((update: PriceUpdateEvent) => {
    // Update trip table with new prices
    setTrips((prev) =>
      prev.map((trip) => {
        if (trip.id === update.trip_id) {
          return {
            ...trip,
            total_price: update.total_price ? Number.parseFloat(update.total_price) : null,
            updated_at: update.updated_at,
          };
        }
        return trip;
      })
    );

    // Clear any pending refresh indicator for this trip
    setPendingRefreshes((prev) => prev.filter((p) => p.tripId !== update.trip_id));
    if (!refreshAllActiveRef.current) bumpInsights();
  }, [bumpInsights]);

  // Subscribe to SSE for real-time price updates
  const { isConnected } = useSSE({
    autoConnect: true,
    onPriceUpdate: handlePriceUpdate,
    onError: (err) => {
      console.error("SSE error:", err);
      logClientEvent("sse.error", { message: errorMessage(err), level: "warn" });
    },
  });

  const fetchTrips = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    const isFirstLoad = !tripsRequestedRef.current;
    tripsRequestedRef.current = true;

    try {
      const response = await api.trips.list();
      const displayTrips = response.data.map(mapApiTripToDisplayTrip);
      setTrips(displayTrips);
      if (!isFirstLoad) bumpInsights();
    } catch (err) {
      console.error("Failed to fetch trips:", err);
      logClientEvent("trip.load.failed", {
        message: errorMessage(err),
        level: "error",
        context: { status: err instanceof ApiError ? err.status : undefined },
      });
      if (err instanceof ApiError) {
        setError(err.detail || err.message);
      } else {
        setError("Failed to load trips. Please try again.");
      }
    } finally {
      setIsLoading(false);
    }
  }, [bumpInsights]);

  // Fetch trips on mount
  useEffect(() => {
    fetchTrips();
  }, [fetchTrips]);

  const stopPolling = useCallback(() => {
    if (pollIntervalRef.current) {
      clearInterval(pollIntervalRef.current);
      pollIntervalRef.current = null;
    }
  }, []);

  const pollRefreshStatus = useCallback(
    async (refreshGroupId: string) => {
      try {
        const response = await api.trips.getRefreshStatus(refreshGroupId);
        const status = response.data;

        setRefreshProgress({
          total: status.total,
          completed: status.completed,
          failed: status.failed,
        });

        // Check if refresh is complete
        if (
          status.status === "completed" ||
          status.status === "failed" ||
          status.completed + status.failed >= status.total
        ) {
          stopPolling();
          refreshAllActiveRef.current = false;
          setIsRefreshing(false);
          setRefreshProgress(null);

          // Show appropriate toast based on results
          if (status.total === 0) {
            toast.info("No trips to refresh", {
              description: "Create a trip to start tracking prices.",
            });
          } else if (status.completed === 0 && status.failed > 0) {
            toast.error("Refresh failed", {
              description: `All ${status.failed} trips failed to update.`,
            });
          } else if (status.failed > 0) {
            toast.warning("Prices partially refreshed", {
              description: `${status.completed} trips updated, ${status.failed} failed.`,
            });
          } else if (status.completed > 0) {
            toast.success("Prices refreshed", {
              description:
                status.completed === 1
                  ? "Trip prices have been updated."
                  : `All ${status.completed} trip prices have been updated.`,
            });
          } else {
            // completed === 0, failed === 0, total > 0: unusual state
            toast.info("Refresh completed", {
              description: "No price updates were found.",
            });
          }

          // Reload trips data to get updated prices
          fetchTrips();
        }
      } catch (err) {
        // If we can't get status, stop polling but don't show error
        // (the refresh might still be running)
        console.error("Failed to poll refresh status:", err);
        logClientEvent("refresh.poll.failed", { message: errorMessage(err), level: "warn" });
        stopPolling();
        if (refreshAllActiveRef.current) {
          refreshAllActiveRef.current = false;
          bumpInsights();
        }
        setIsRefreshing(false);
        setRefreshProgress(null);
      }
    },
    [stopPolling, fetchTrips, bumpInsights]
  );

  const handleRefreshAll = async () => {
    refreshAllActiveRef.current = true;
    setIsRefreshing(true);
    setRefreshProgress(null);

    try {
      const response = await api.trips.refreshAll();
      const refreshGroupId = response.data.refresh_group_id;

      // Wait a moment for the workflow to start and set initial state
      await new Promise(resolve => setTimeout(resolve, 500));

      // Start polling for status
      pollIntervalRef.current = setInterval(() => {
        pollRefreshStatus(refreshGroupId);
      }, REFRESH_POLL_INTERVAL);

      // Do an immediate status check
      await pollRefreshStatus(refreshGroupId);
    } catch (err) {
      refreshAllActiveRef.current = false;
      setIsRefreshing(false);
      setRefreshProgress(null);

      if (err instanceof ApiError) {
        if (err.status === 409) {
          toast.error("Refresh already in progress", {
            description: "Please wait for the current refresh to complete.",
          });
        } else {
          toast.error("Refresh failed", {
            description: err.detail || "Could not refresh prices. Please try again.",
          });
        }
      } else {
        toast.error("Refresh failed", {
          description: "Could not refresh prices. Please try again.",
        });
      }
    }
  };

  const handleTripDeleted = useCallback(
    (tripId: string) => {
      setTrips((prev) => prev.filter((t) => t.id !== tripId));
      bumpInsights();
    },
    [bumpInsights]
  );

  const handleStatusChange = useCallback(
    (tripId: string, newStatus: DisplayStatus) => {
      setTrips((prev) =>
        prev.map((t) => (t.id === tripId ? { ...t, status: newStatus } : t))
      );
      bumpInsights();
    },
    [bumpInsights]
  );

  const handleUpdatedAtChange = useCallback(
    (tripId: string, updatedAt: string) => {
      setTrips((prev) =>
        prev.map((t) => (t.id === tripId ? { ...t, updated_at: updatedAt } : t))
      );
      bumpInsights();
    },
    [bumpInsights]
  );

  const handleDeleteAll = async () => {
    setIsDeletingAll(true);
    try {
      const response = await api.trips.deleteAll();
      const count = response.data.deleted_count;
      setTrips([]);
      toast.success(
        count === 1 ? "1 trip deleted" : `${count} trips deleted`
      );
    } catch (err) {
      if (err instanceof ApiError) {
        toast.error(err.detail || "Failed to delete trips");
      } else {
        toast.error("Failed to delete trips");
      }
    } finally {
      setIsDeletingAll(false);
    }
  };

  const handleRetry = () => {
    setError(null);
    fetchTrips();
  };

  // Handle tool results from chat - only refetch for tools that modify trip data
  const handleToolResult = useCallback((result: ToolResult) => {
    // For refresh_all_trip_prices (all trips), start polling for completion instead of immediate refetch
    if (result.name === "refresh_all_trip_prices" && !result.isError) {
      const workflowId = (result.result as { workflow_id?: string })?.workflow_id;
      if (workflowId) {
        // Start polling for refresh completion (same as dashboard button)
        setIsRefreshing(true);
        setRefreshProgress(null);

        // Wait a moment for the workflow to start, then begin polling
        setTimeout(async () => {
          pollIntervalRef.current = setInterval(() => {
            pollRefreshStatus(workflowId);
          }, REFRESH_POLL_INTERVAL);

          // Do an immediate status check
          await pollRefreshStatus(workflowId);
        }, 500);
        return;
      }
    }

    // For refresh_trip_prices (single trip), track the pending state
    // The SSE will deliver the price update and clear this pending state
    if (result.name === "refresh_trip_prices" && !result.isError) {
      const tripId = (result.result as { trip_id?: string })?.trip_id;
      if (tripId) {
        setPendingRefreshes((prev) => [...prev, { toolCallId: result.toolCallId, tripId }]);
      }
      return;
    }

    // For mutating tools, refetch the trip list immediately
    const mutatingTools = [
      "create_trip",
      "delete_trip",
      "pause_trip",
      "resume_trip",
      "set_notification",
    ];
    if (mutatingTools.includes(result.name)) {
      // Show a toast for create_trip to indicate the trip was created
      if (result.name === "create_trip" && !result.isError) {
        const tripName = (result.result as { name?: string })?.name;
        toast.success(`Trip "${tripName || "New trip"}" created`, {
          description: "Fetching initial prices...",
        });
      }
      fetchTrips();
    }
  }, [fetchTrips, pollRefreshStatus]);

  const tripIds = trips.map((t) => t.id);
  let listState: InsightsListState = "ready";
  if (error) listState = "error";
  else if (isLoading) listState = "loading";
  else if (trips.length === 0) listState = "empty";

  return (
    <>
      <SignBand title="Trips" />
      {/* Page header with title and action buttons */}
      <div className={styles.pageHeader}>
        <h1 className={styles.title}>Your Trips</h1>
        <div className={styles.headerActions}>
          <Button
            variant="outline"
            size="sm"
            onClick={handleRefreshAll}
            disabled={isRefreshing || trips.length === 0}
          >
            <RefreshCw
              className={`h-4 w-4 ${isRefreshing ? "animate-spin" : ""}`}
            />
            {isRefreshing
              ? refreshProgress
                ? `Refreshing ${refreshProgress.completed}/${refreshProgress.total}...`
                : "Starting refresh..."
              : "Refresh All"}
          </Button>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                disabled={isDeletingAll || trips.length === 0}
              >
                <Trash2 className="h-4 w-4" />
                Delete All
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Delete all trips?</AlertDialogTitle>
                <AlertDialogDescription>
                  This will permanently delete all {trips.length} trip{trips.length !== 1 ? "s" : ""} and their
                  price history. This action cannot be undone.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={isDeletingAll}>Cancel</AlertDialogCancel>
                <AlertDialogAction onClick={handleDeleteAll} disabled={isDeletingAll}>
                  {isDeletingAll ? "Deleting..." : "Delete All"}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
          <ChatToggle
            isExpanded={isChatExpanded}
            onToggle={setChatExpanded}
          />
          <Button asChild size="sm">
            <Link href="/trips/new">
              <Plus className="h-4 w-4" />
              New Trip
            </Link>
          </Button>
        </div>
      </div>

      {/* Insights, trip table and chat: named grid areas, see page.module.css */}
      <div className={`${styles.columns} ${!isChatExpanded ? styles.chatCollapsed : ""}`}>
        {/* Insights: mounted from the start with its own skeleton; hides itself
            once the list has loaded empty or failed. */}
        <InsightsColumn
          version={insightsVersion}
          listState={listState}
          tripIds={tripIds}
          className={styles.insightsPanel}
        />

        {/* Trip table panel */}
        <div className={styles.tablePanel}>
          {error ? (
            <FailedState onRetry={handleRetry} />
          ) : isLoading ? (
            <div className={styles.tableWrapper}>
              <Table className={styles.tripTable} noWrapper>
                <TableHeader>
                  <TableRow>
                    <TableHead>Trip</TableHead>
                    <TableHead>Route</TableHead>
                    <TableHead>Dates</TableHead>
                    <TableHead className="text-right">Total</TableHead>
                    <TableHead className="w-10"><span className="sr-only">Actions</span></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <TripTableSkeleton />
                </TableBody>
              </Table>
            </div>
          ) : trips.length === 0 ? (
            <EmptyState />
          ) : isCompact ? (
            <div className={styles.tripCards}>
              {trips.map((trip) => (
                <Link
                  key={trip.id}
                  href={`/trips/${trip.id}`}
                  className={styles.tripCard}
                >
                  <div className={styles.tripCardHead}>
                    <div className={styles.tripName}>
                      <span className={styles.tripCardName}>{trip.name}</span>
                      <StatusChip trip={trip} />
                      <PurchaseChips trip={trip} />
                    </div>
                    <span className={`${styles.price} ${styles.priceTotal}`}>
                      {tripTotalText(trip)}
                    </span>
                  </div>
                  <div className={styles.tripCardMeta}>
                    <span className={styles.route}>
                      <span>{trip.origin_airport}</span>
                      <span className={styles.routeArrow}>
                        {trip.is_round_trip ? "↔" : "→"}
                      </span>
                      <span>{trip.destination_code}</span>
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {formatShortDate(trip.depart_date)}
                      {trip.return_date &&
                        ` – ${formatShortDate(trip.return_date)}`}
                    </span>
                  </div>
                </Link>
              ))}
            </div>
          ) : (
            <div className={styles.tableWrapper}>
              <Table className={styles.tripTable} noWrapper>
                <TableHeader>
                  <TableRow>
                    <TableHead>Trip</TableHead>
                    <TableHead>Route</TableHead>
                    <TableHead>Dates</TableHead>
                    <TableHead className="text-right">Total</TableHead>
                    <TableHead className="w-10"><span className="sr-only">Actions</span></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {trips.map((trip) => (
                    <TripRowContextMenu
                      key={trip.id}
                      tripId={trip.id}
                      tripName={trip.name}
                      tripStatus={trip.status}
                      onRefresh={fetchTrips}
                      onDeleted={() => handleTripDeleted(trip.id)}
                      onStatusChange={handleStatusChange}
                      onUpdatedAtChange={handleUpdatedAtChange}
                      nothingToTrack={trip.all_booked}
                    >
                      <TableRow className={styles.clickableRow}>
                        <TableCell className="font-medium">
                          <div className={styles.tripName}>
                            <Link href={`/trips/${trip.id}`} className={styles.rowLink}>
                              {trip.name}
                            </Link>
                            <StatusChip trip={trip} />
                            <PurchaseChips trip={trip} />
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className={styles.route}>
                            <span>{trip.origin_airport}</span>
                            <span className={styles.routeArrow}>
                              {trip.is_round_trip ? "↔" : "→"}
                            </span>
                            <span>{trip.destination_code}</span>
                          </div>
                        </TableCell>
                        <TableCell className={styles.dates}>
                          {formatShortDate(trip.depart_date)}
                          {trip.return_date && ` – ${formatShortDate(trip.return_date)}`}
                        </TableCell>
                        <TableCell
                          className={`text-right ${styles.price} ${styles.priceTotal}`}
                        >
                          {tripTotalText(trip)}
                        </TableCell>
                        <TripRowKebab
                          tripId={trip.id}
                          tripName={trip.name}
                          tripStatus={trip.status}
                          onRefresh={fetchTrips}
                          onDeleted={() => handleTripDeleted(trip.id)}
                          onStatusChange={handleStatusChange}
                          onUpdatedAtChange={handleUpdatedAtChange}
                          nothingToTrack={trip.all_booked}
                        />
                      </TableRow>
                    </TripRowContextMenu>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          {!error && !isLoading && trips.length > 0 && (
            <div className={styles.tableFooter}>
              <span>
                {trips.length} trip{trips.length === 1 ? "" : "s"}
              </span>
              <span>
                {lastRefreshed
                  ? `Last refreshed ${formatTimestamp(lastRefreshed).toLowerCase()} · daily at 6:00 AM`
                  : "Prices refresh daily at 6:00 AM"}
              </span>
            </div>
          )}
        </div>

        {/* Chat panel - keep ChatProvider mounted to preserve conversation state */}
        {isHydrated && (
          <div className={styles.chatPanel} style={{ display: isChatExpanded ? undefined : "none" }}>
            <ChatProvider
              api={`${process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000"}/v1/chat/messages`}
              onToolResult={handleToolResult}
              pendingRefreshIds={pendingRefreshIds}
            >
              <ChatPanelWithElicitation
                showCloseButton
                onClose={() => setChatExpanded(false)}
                onTripCreated={fetchTrips}
              />
            </ChatProvider>
          </div>
        )}
      </div>

      {/* Floating toggle for mobile when chat is collapsed */}
      {isHydrated && (
        <FloatingChatToggle
          isExpanded={isChatExpanded}
          onToggle={setChatExpanded}
        />
      )}
    </>
  );
}
