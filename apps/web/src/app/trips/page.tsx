"use client";

import { useState, useCallback, useRef, useEffect, useMemo, type ReactNode } from "react";

import { RefreshCw, Plane, AlertTriangle, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { toast } from "sonner";
import { Button } from "../../components/ui/button";
import { Skeleton } from "../../components/ui/skeleton";
import { EmptyState } from "../../components/ui/empty-state";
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
import { formatTimestamp } from "@/lib/format";
import { api, ApiError, type TripResponse } from "@/lib/api";
import { formatDailyLimit, refreshErrorCopy } from "@/lib/limits";
import { nothingLeftToTrack } from "@/lib/purchases";
import { logClientEvent, errorMessage } from "@/lib/telemetry";
import { TripRowActions, TripRowContextMenu } from "@/components/trip-row-actions";
import { TripRow, TripRowList, type TripStatus, type TripSummary } from "@/components/trips/trip-row";
import { useFeatures } from "@/context/FeaturesContext";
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

type DisplayStatus = TripStatus;
type DisplayTrip = TripSummary;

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
    flight_price: trip.current_flight_price ? Number.parseFloat(trip.current_flight_price) : null,
    hotel_price: trip.current_hotel_price ? Number.parseFloat(trip.current_hotel_price) : null,
    track_flights: trip.track_flights,
    track_hotels: trip.track_hotels,
    alert: trip.alert,
    updated_at: trip.last_refreshed || null,
    purchases,
    all_booked: nothingLeftToTrack(trip),
    legs: (trip.legs ?? []).map(({ origin, destination }) => ({ origin, destination })),
  };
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

/** The rows' column headers, for assistive tech only (DOM order of a TripRow's cells). */
const COLUMNS = ["Trip", "Route", "Dates", "Total", "Actions"] as const;

/** The trip list's header: what it holds, and when prices last moved. */
function ListHead({ title, aside }: Readonly<{ title: string; aside?: string }>) {
  return (
    <div className={styles.colHead}>
      <h2 className={styles.colTitle}>{title}</h2>
      {aside ? <span className={styles.colAside}>{aside}</span> : null}
    </div>
  );
}

function TripListSkeleton() {
  return (
    <>
      {[1, 2, 3].map((i) => (
        <div key={i} className={styles.skeletonRow} data-testid="trip-row-skeleton">
          <Skeleton className="h-5 w-[45%]" />
          <Skeleton className="h-4 w-[70%]" />
        </div>
      ))}
    </>
  );
}

function NewTripLink() {
  return (
    <Button asChild>
      <Link href="/trips/new">
        <Plus className="h-4 w-4" aria-hidden="true" />
        New trip
      </Link>
    </Button>
  );
}

function FailedState({ onRetry }: Readonly<{ onRetry: () => void }>) {
  return (
    <EmptyState
      icon={AlertTriangle}
      tone="stop"
      title="Failed to load trips"
      body="We couldn't fetch your trips. Please try again."
      action={
        <Button variant="outline" onClick={onRetry}>
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          Retry
        </Button>
      }
    />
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
    noteDailyLimit,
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
      const { tripId, asksAgain } = await processElicitationResponse(response);

      // The assistant asked for another form, which is open now.
      if (!tripId && asksAgain) return;

      // No trip id means the server refused the trip; its reply in the chat says why.
      if (!tripId) {
        toast.error("Trip not created", {
          description: "The assistant's reply in the chat says why.",
        });
        return;
      }

      toast.success(`Trip "${data.name}" created`, {
        description: "Fetching initial prices...",
      });

      // Notify parent to refresh trips
      onTripCreated();

      try {
        await api.trips.refresh(tripId);
      } catch (refreshErr) {
        console.error("[ChatPanelWithElicitation] Failed to trigger price refresh:", refreshErr);
        // Don't show error toast - the trip was created successfully
      }
    } catch (err) {
      console.error("[ChatPanelWithElicitation] Elicitation submission failed:", err);
      logClientEvent("elicitation.submit.failed", {
        message: errorMessage(err),
        level: "error",
        context: { status: err instanceof ApiError ? err.status : undefined },
      });
      // The daily assistant limit also turns sending off in the panel.
      const limit = noteDailyLimit(err);
      if (limit) {
        toast.error("Daily limit reached", {
          description: formatDailyLimit(limit),
        });
      } else if (err instanceof ApiError) {
        toast.error("Failed to create trip", {
          description: err.detail,
        });
      } else {
        toast.error("Failed to create trip", {
          description: "An unexpected error occurred. Please try again.",
        });
      }
    }
  }, [threadId, pendingElicitation, setPendingElicitation, processElicitationResponse, noteDailyLimit, onTripCreated]);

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
  const { multiCityTrips } = useFeatures();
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
            flight_price: update.flight_price ? Number.parseFloat(update.flight_price) : null,
            hotel_price: update.hotel_price ? Number.parseFloat(update.hotel_price) : null,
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

      const specific = refreshErrorCopy(err);
      if (specific) {
        toast.error(specific.title, { description: specific.message });
      } else if (err instanceof ApiError) {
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

  const refreshLabel = isRefreshing
    ? refreshProgress
      ? `Refreshing ${refreshProgress.completed}/${refreshProgress.total}...`
      : "Starting refresh..."
    : "Refresh all";

  const bandActions = (
    <>
      <Button variant="outline" onClick={handleRefreshAll} disabled={isRefreshing || trips.length === 0}>
        <RefreshCw className={`h-4 w-4 ${isRefreshing ? "animate-spin" : ""}`} aria-hidden="true" />
        {refreshLabel}
      </Button>
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button variant="destructive" disabled={isDeletingAll || trips.length === 0}>
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            Delete all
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
              {isDeletingAll ? "Deleting..." : "Delete all"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <ChatToggle isExpanded={isChatExpanded} onToggle={setChatExpanded} />
      <NewTripLink />
    </>
  );

  let list: ReactNode;
  if (error) {
    list = (
      <div className={styles.emptyPanel}>
        <FailedState onRetry={handleRetry} />
      </div>
    );
  } else if (isLoading) {
    list = (
      <>
        <ListHead title="Trips" />
        <TripListSkeleton />
      </>
    );
  } else if (trips.length === 0) {
    list = (
      <div className={styles.emptyPanel}>
        <EmptyState
          icon={Plane}
          title="No trips yet"
          body="Create your first trip to start tracking prices."
          action={<NewTripLink />}
        />
      </div>
    );
  } else {
    list = (
      <>
        <ListHead
          title={`${trips.length} trip${trips.length === 1 ? "" : "s"}`}
          aside={
            lastRefreshed
              ? `Last refreshed ${formatTimestamp(lastRefreshed).toLowerCase()} · daily at 6:00 AM`
              : "Prices refresh daily at 6:00 AM"
          }
        />
        <div role="table" aria-label="Trips" className={styles.rows}>
          <div role="rowgroup" className="sr-only">
            {/* biome-ignore lint/a11y/useFocusableInteractive: a static table row, not a grid; nothing to focus */}
            <div role="row">
              {COLUMNS.map((column) => (
                // biome-ignore lint/a11y/useFocusableInteractive: a static column header, not a grid cell
                <span key={column} role="columnheader">
                  {column}
                </span>
              ))}
            </div>
          </div>
          <TripRowList>
            {trips.map((trip) => {
              const rowActions = {
                tripId: trip.id,
                tripName: trip.name,
                tripStatus: trip.status,
                onRefresh: fetchTrips,
                onDeleted: () => handleTripDeleted(trip.id),
                onStatusChange: handleStatusChange,
                onUpdatedAtChange: handleUpdatedAtChange,
                nothingToTrack: trip.all_booked,
              };
              return (
                <TripRowContextMenu key={trip.id} {...rowActions}>
                  <TripRow
                    trip={multiCityTrips ? trip : { ...trip, legs: undefined }}
                    actions={<TripRowActions {...rowActions} />}
                  />
                </TripRowContextMenu>
              );
            })}
          </TripRowList>
        </div>
      </>
    );
  }

  // Without insights (list empty or failed, or no active trip) the grid
  // drops that area itself, see :has() in page.module.css.
  const homeClass = `${styles.home} ${isChatExpanded ? styles.chatOpen : ""}`;

  return (
    <>
      <SignBand title="Your trips" actions={bandActions} />

      {/* Insights, trip list and chat: named grid areas, see page.module.css */}
      <div className={homeClass}>
        {/* Insights: mounted from the start with its own skeleton; hides itself
            once the list has loaded empty or failed. */}
        <InsightsColumn
          version={insightsVersion}
          listState={listState}
          tripIds={tripIds}
          chatOpen={isChatExpanded}
          className={styles.insightsArea}
        />

        <section className={styles.listArea} aria-busy={isLoading}>
          {list}
        </section>

        {/* Chat: the 360 column from expanded. Below that ChatPanel turns itself
            into a drawer (its own scrim, dialog role and focus handling), so this
            cell takes no grid row. ChatProvider stays mounted while hidden to keep
            the conversation; the panel reads its visibility from display:none. */}
        {isHydrated && (
          <div className={styles.chatArea} style={{ display: isChatExpanded ? undefined : "none" }}>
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

      {/* Below expanded, the fixed Chat button opens ChatPanel's drawer */}
      {isHydrated && <FloatingChatToggle isExpanded={isChatExpanded} onToggle={setChatExpanded} />}
    </>
  );
}
