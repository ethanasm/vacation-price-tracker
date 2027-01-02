/**
 * API client with automatic 401 retry via token refresh.
 *
 * Types are imported from the generated OpenAPI types where available.
 * Extended types for UI-specific features are defined here.
 */

// =============================================================================
// Re-export generated types for use throughout the app
// =============================================================================
export type {
  FeatureFlagItem,
  UserAccessItem,
  UserAccessResponse,
  TripStatus,
  TripCreate,
  TripResponse,
  FlightPrefs,
  HotelPrefs,
  NotificationPrefsInput,
  NotificationPrefsOutput,
  PriceSnapshotResponse as PriceSnapshot,
  RefreshStartResponse,
  RefreshStatusResponse,
  TripStatusUpdate,
  CabinClass,
  StopsMode,
  RoomSelectionMode,
  ThresholdType,
  CreateTripRequest,
  CreateTripResponse,
  GetTripDetailsResponse,
  RefreshAllResponse,
  ListTripsResponse,
  ListTripsParams,
  FlightSegment as ApiFlightSegment,
  FlightItinerary as ApiFlightItinerary,
  FlightOffer as ApiFlightOffer,
  HotelOffer as ApiHotelOffer,
  RouteInsights,
  ExcludedOffer,
  ExcludedOfferKind,
  Purchase,
  PurchaseCreate,
  PurchaseKind,
  BookingOption,
  BookingOptions,
  BookingTicket,
  AlertAdjustment,
  InsightsResponse,
  TripInsight,
  SideInsight,
  SparkPoint,
  RouteBand,
  InsightsSummary,
} from "./api/index";

import type {
  UserResponse,
  CurrentUserResponse,
  SignInOptions,
  FeatureFlagItem as GeneratedFeatureFlagItem,
  FeatureFlagsResponse as GeneratedFeatureFlagsResponse,
  UserAccessItem as GeneratedUserAccessItem,
  UserAccessResponse as GeneratedUserAccessResponse,
  TripDetail as GeneratedTripDetail,
  TripCreate,
  TripResponse,
  TripStatus,
  PriceSnapshotResponse,
  RefreshStartResponse,
  RefreshStatusResponse,
  TripStatusUpdate,
  CreateTripResponse as GeneratedCreateTripResponse,
  GetTripDetailsResponse as GeneratedGetTripDetailsResponse,
  RefreshAllResponse as GeneratedRefreshAllResponse,
  GetRefreshStatusResponse as GeneratedGetRefreshStatusResponse,
  ListTripsResponse as GeneratedListTripsResponse,
  ExcludedOffer as GeneratedExcludedOffer,
  ExcludedOfferKind as GeneratedExcludedOfferKind,
  Purchase as GeneratedPurchase,
  PurchaseCreate as GeneratedPurchaseCreate,
  BookingOptions as GeneratedBookingOptions,
  ComparedFlightsOptions as GeneratedComparedFlightsOptions,
  InsightsResponse as GeneratedInsightsResponse,
  InsightsSummary as GeneratedInsightsSummary,
  ComparisonOut,
  ComparisonCreate,
  DraftCreate,
  DraftOut,
  DraftTracked,
  ComparisonCost,
  NearbyStart,
  TrackWeek,
  TrackedWeek,
} from "./api/index";

/** Until when a booked hotel can be cancelled for free, as the user saved it. */
export type HotelCancellation = NonNullable<GeneratedTripDetail["hotel_cancellation"]>;
export type CancellationUpdate = NonNullable<GeneratedPurchaseCreate["cancellation"]>;

/** The hotel a trip is priced by. */
export type PickedHotel = NonNullable<GeneratedTripDetail["picked_hotel"]>;

/**
 * Extended TripDetail with track_flights/track_hotels flags and hotel city field.
 * The generated OpenAPI type does not yet include these fields (added in Task 9).
 */
export type TripDetail = Omit<GeneratedTripDetail, "hotel_prefs" | "flights_paused"> & {
  track_flights?: boolean;
  track_hotels?: boolean;
  /** The server defaults it to false; optional so older fixtures and payloads still type. */
  flights_paused?: boolean;
  hotel_prefs?: (Omit<NonNullable<GeneratedTripDetail["hotel_prefs"]>, "city"> & {
    city?: string | null;
  }) | null;
};

/** Who is signed in. `locked`: the app is closed to them until they subscribe. */
export type User = UserResponse & Partial<Pick<CurrentUserResponse, "locked">>;

import type { Plan } from "./plan";
import { searchAirports } from "./airport-search";

/** Where a price's Book link goes: a page on the API that passes the browser on to the seller. */
export function sellerUrl(path: string): string {
  return `${API_BASE_URL}${path}`;
}

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || "https://localhost:8000";
/** Snapshot history window for trip detail: the API maximum (kept equal to mobile). */
export const TRIP_HISTORY_LIMIT = 100;
/** Sent on the window when the API answers that the caller has to subscribe first. */
export const LOCKED_EVENT = "vpt:locked";
/** Fired when the server refuses the assistant because AI sharing is not allowed (any more). */
export const AI_PERMISSION_EVENT = "vpt:ai-permission";
const CSRF_COOKIE_NAME = "csrf_token";
const CSRF_HEADER_NAME = "X-CSRF-Token";

// =============================================================================
// Error classes
// =============================================================================

export class AuthError extends Error {
  /** `unreachable`: nobody answered, so the session may well still be good. */
  constructor(
    message = "Authentication failed",
    readonly unreachable = false,
  ) {
    super(message);
    this.name = "AuthError";
  }
}

/** Extra problem-details members the cost-cap errors carry. */
export interface ProblemExtras {
  /** Which daily allowance ran out: `assistant` or `price_checks`. */
  limit?: string;
  /** Seconds until the caller may try again. */
  retryAfter?: number;
  /** A full plan that pausing one of the user's trips would make room in. */
  pausingHelps?: boolean;
}

export class ApiError extends Error {
  status: number;
  detail: string;
  /** The problem-details `type` URI, when the server sent one. */
  type?: string;
  limit?: string;
  retryAfter?: number;
  pausingHelps: boolean;

  constructor(status: number, message: string, detail?: string, type?: string, extras?: ProblemExtras) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail || message;
    this.type = type;
    this.limit = extras?.limit;
    this.retryAfter = extras?.retryAfter;
    this.pausingHelps = extras?.pausingHelps ?? false;
  }
}

/**
 * An ApiError carrying everything a problem+json body says: `type`, plus the
 * cost-cap members `limit` and `retry_after` (falling back to the Retry-After
 * header). Used by the routes the per-user caps guard (refresh, assistant).
 */
function problemError(response: Response, body: Record<string, unknown>, fallbackTitle: string): ApiError {
  const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  const headerSeconds = Number(response.headers?.get?.("Retry-After") ?? Number.NaN);
  const seconds = typeof body.retry_after === "number" ? body.retry_after : headerSeconds;
  return new ApiError(response.status, str(body.title) ?? fallbackTitle, str(body.detail), str(body.type), {
    limit: str(body.limit),
    retryAfter: Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined,
    pausingHelps: body.pausing_helps === true,
  });
}

// =============================================================================
// Extended types for UI features (not in OpenAPI spec yet)
// =============================================================================

// Flight offer from search results (Phase 2+ feature)
export interface FlightOffer {
  id: string;
  airline: string;
  airline_code: string;
  flight_number: string;
  departure_time: string;
  arrival_time: string;
  duration_minutes: number;
  stops: number;
  stop_cities?: string[];
  cabin: string;
  price: string;
  return_flight?: {
    flight_number: string;
    departure_time: string;
    arrival_time: string;
    duration_minutes: number;
    stops: number;
  };
}

// Hotel offer being tracked (Phase 2+ feature)
export interface HotelOffer {
  id: string;
  hotel_name: string;
  hotel_id: string;
  star_rating: number;
  room_type: string;
  room_description: string;
  price_per_night: string;
  total_price: string;
  amenities: string[];
  image_url?: string;
}

// Price history for a specific hotel (Phase 2+ feature)
export interface HotelPriceHistory {
  hotel_id: string;
  snapshots: Array<{
    date: string;
    price_per_night: string;
    total_price: string;
  }>;
}

// Extended trip detail response with flight/hotel offers (Phase 2+ feature)
export interface TripDetailResponseExtended {
  trip: TripDetail;
  top_flights: FlightOffer[];
  tracked_hotels: HotelOffer[];
  price_history: PriceSnapshotResponse[];
  hotel_price_histories: HotelPriceHistory[];
}

// Simple trip detail response matching current API
export interface TripDetailResponse {
  trip: TripDetail;
  price_history: PriceSnapshotResponse[];
}

/** Change a trip's flights or hotel; every such endpoint returns the trip detail body inside the API envelope. */
async function sendPick(
  path: string,
  body: unknown,
  failure: string,
  method: "PATCH" | "PUT" | "POST" | "DELETE" = "PATCH",
): Promise<TripDetailResponse> {
  const response = await fetchWithAuth(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new ApiError(response.status, error.title || failure, error.detail, error.type);
  }
  const envelope: ApiResponse<TripDetailResponse> = await response.json();
  return envelope.data;
}

async function sendBilling<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetchWithAuth(`/v1/billing/${path}`, {
    method: "POST",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    throw problemError(response, await response.json().catch(() => ({})), "The payment service didn't answer");
  }
  return response.status === 204 ? (undefined as T) : response.json();
}

/** One call to `/v1/comparisons`, unwrapped. */
async function compare<T>(path: string, fallbackTitle: string, body?: unknown): Promise<T> {
  const response = await fetchWithAuth(`/v1/comparisons${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    throw problemError(response, await response.json().catch(() => ({})), fallbackTitle);
  }
  return ((await response.json()) as ApiResponse<T>).data;
}

/** One call to `/v1/trip-drafts`, unwrapped. */
async function draftCall<T>(method: string, path: string, fallbackTitle: string, body?: unknown, headers = {}): Promise<T> {
  const response = await fetchWithAuth(`/v1/trip-drafts${path}`, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    throw problemError(response, await response.json().catch(() => ({})), fallbackTitle);
  }
  return response.status === 204 ? (undefined as T) : ((await response.json()) as ApiResponse<T>).data;
}

// Generic API response wrapper
export interface ApiResponse<T> {
  data: T;
  meta?: {
    page?: number;
    limit?: number;
    total?: number;
    total_pages?: number;
    [key: string]: unknown;
  } | null;
}

// Conversation types for chat history
export interface ConversationSummary {
  id: string;
  title: string | null;
  created_at: string;
  updated_at: string;
}

export interface ChatMessageResponse {
  id: string;
  role: string;
  content: string;
  tool_calls: Array<{
    id: string;
    name: string;
    arguments: string;
  }> | null;
  tool_call_id: string | null;
  name: string | null;
  created_at: string;
}

export interface ConversationDetail {
  conversation: ConversationSummary;
  messages: ChatMessageResponse[];
}

export interface ConversationListResponse {
  data: ConversationSummary[];
}

export interface ConversationDetailResponse {
  data: ConversationDetail;
}

// Trip update request (PATCH endpoint - not fully in OpenAPI spec)
export interface UpdateTripRequest {
  name?: string;
  origin_airport?: string;
  destination_code?: string;
  is_round_trip?: boolean;
  depart_date?: string;
  return_date?: string | null;
  adults?: number;
  track_flights?: boolean;
  track_hotels?: boolean;
  flight_prefs?: {
    airlines: string[];
    stops_mode: string;
    max_stops: number | null;
    cabin: string;
    include_basic_fares?: boolean;
    include_agency_fares?: boolean;
  } | null;
  hotel_prefs?: {
    rooms: number;
    adults_per_room: number;
    city: string;
    room_selection_mode: string;
    preferred_room_types: string[];
    preferred_views: string[];
    min_star_rating: number | null;
    check_in?: string | null;
    check_out?: string | null;
  } | null;
  notification_prefs?: {
    threshold_type: string;
    threshold_value: number;
    notify_without_threshold: boolean;
    email_enabled: boolean;
  };
  /** The flights in order (1 to 6): sent when they changed. */
  legs?: { origin: string; destination: string; depart_date: string }[];
}

function getCookieValue(name: string): string | null {
  if (typeof document === "undefined") {
    return null;
  }

  const cookies = document.cookie ? document.cookie.split("; ") : [];
  for (const cookie of cookies) {
    const [key, ...rest] = cookie.split("=");
    if (key === name) {
      return decodeURIComponent(rest.join("="));
    }
  }
  return null;
}

function withCsrfHeaders(options: RequestInit): RequestInit {
  const method = (options.method || "GET").toUpperCase();
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
    return options;
  }

  const csrfToken = getCookieValue(CSRF_COOKIE_NAME);
  if (!csrfToken) {
    return options;
  }

  const headers = new Headers(options.headers || {});
  if (!headers.has(CSRF_HEADER_NAME)) {
    headers.set(CSRF_HEADER_NAME, csrfToken);
  }

  return { ...options, headers };
}

/** "refused": the session is over. "unreachable": nobody could say, so ask again later. */
export type RefreshOutcome = "renewed" | "refused" | "unreachable";

/**
 * Attempts to refresh the access token.
 *
 * Single-flight: the backend rotates the refresh token on every call, so two
 * concurrent refreshes would race — the loser presents an already-rotated
 * token, gets a 401, and the session looks dead even though it isn't.
 * Concurrent callers therefore share one in-flight request.
 */
let refreshInFlight: Promise<RefreshOutcome> | null = null;

export function refreshAccessToken(): Promise<RefreshOutcome> {
  refreshInFlight ??= (async () => {
    try {
      const response = await fetch(`${API_BASE_URL}/v1/auth/refresh`, withCsrfHeaders({
        method: "POST",
        credentials: "include",
      }));
      if (response.ok) return "renewed";
      return response.status === 401 || response.status === 403 ? "refused" : "unreachable";
    } catch {
      return "unreachable";
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

/**
 * Fetch wrapper that automatically handles 401 responses by refreshing the token.
 * On successful refresh, retries the original request once.
 * On refresh failure or network error, throws AuthError.
 */
export async function fetchWithAuth(
  url: string,
  options: RequestInit = {}
): Promise<Response> {
  const fullUrl = url.startsWith("http") ? url : `${API_BASE_URL}${url}`;

  const fetchOptions: RequestInit = withCsrfHeaders({
    ...options,
    credentials: "include",
  });

  let response: Response;

  try {
    response = await fetch(fullUrl, fetchOptions);
  } catch {
    // Network error (server down, CORS, etc.)
    throw new AuthError("Unable to connect to server", true);
  }

  // If 401, try to refresh the token and retry once
  if (response.status === 401) {
    const refreshed = await refreshAccessToken();
    if (refreshed !== "renewed") {
      throw new AuthError("Session expired. Please sign in again.", refreshed === "unreachable");
    }

    // Retry the original request
    try {
      response = await fetch(fullUrl, fetchOptions);
    } catch {
      throw new AuthError("Unable to connect to server", true);
    }

    // If still 401 after refresh, throw AuthError
    if (response.status === 401) {
      throw new AuthError("Authentication failed after token refresh.");
    }
  }

  // The trial or the subscription ended while the page was open.
  await announceLock(response);

  return response;
}

/** Whether an answer says to subscribe first. If so the whole app hears it (AuthContext) and locks. */
export async function announceLock(response: Response): Promise<boolean> {
  if (response.status !== 403 || globalThis.window === undefined) return false;
  const problem = await response.clone().json().catch(() => null);
  if (typeof problem?.type !== "string" || !problem.type.endsWith("/subscription-required")) return false;
  globalThis.dispatchEvent(new Event(LOCKED_EVENT));
  return true;
}

/**
 * Typed API client with auth endpoints.
 */
export const api = {
  auth: {
    /**
     * Get the current authenticated user's info.
     * Throws AuthError if not authenticated.
     */
    async me(): Promise<User> {
      const response = await fetchWithAuth("/v1/auth/me");

      if (!response.ok) {
        throw new AuthError("Failed to get user info", response.status >= 500 || response.status === 429);
      }

      return response.json();
    },

    /** Ways to sign in besides Google. Needs no sign-in. */
    async options(): Promise<SignInOptions> {
      const response = await fetch(`${API_BASE_URL}/v1/auth/options`);
      if (!response.ok) throw new ApiError(response.status, "Failed to load sign-in options");
      return response.json();
    },

    /**
     * Log out the current user. Rejects when the server didn't do it: the cookies are
     * still there then, and the account would be back on the next page.
     */
    async logout(): Promise<void> {
      // Its answer would put the cookies back.
      await refreshInFlight;
      const response = await fetch(`${API_BASE_URL}/v1/auth/logout`, withCsrfHeaders({
        method: "POST",
        credentials: "include",
      }));
      if (!response.ok) throw new ApiError(response.status, "Failed to sign out");
    },
  },

  billing: {
    /** The caller's plan: what the locked screen and Settings show. */
    async plan(): Promise<Plan> {
      const response = await fetchWithAuth("/v1/account/plan");
      if (!response.ok) {
        throw problemError(response, await response.json().catch(() => ({})), "Failed to load your plan");
      }
      return response.json();
    },

    /** The address of Stripe's payment page for this account. */
    async checkout(): Promise<string> {
      return (await sendBilling<{ url: string }>("checkout")).url;
    },

    /** Back from the payment page. False: the payment isn't through yet. */
    async finishCheckout(sessionId: string): Promise<boolean> {
      return (await sendBilling<{ finished: boolean }>("checkout/finish", { session_id: sessionId })).finished;
    },

    /** The address of Stripe's page for cancelling, changing the card and paying what is owed. */
    async portal(): Promise<string> {
      return (await sendBilling<{ url: string }>("portal")).url;
    },

    /** End the website subscription now, with the last payment back. For the EU and the UK, within 14 days. */
    async withdraw(): Promise<void> {
      await sendBilling<void>("withdraw");
    },

    /** Read again from the stores what this account has paid for. */
    async refresh(): Promise<void> {
      await sendBilling<void>("refresh");
    },
  },

  users: {
    /**
     * Update the current user's notification preferences.
     * Returns the updated user.
     */
    async updatePreferences(
      emailNotificationsEnabled: boolean
    ): Promise<UserResponse> {
      const response = await fetchWithAuth("/v1/users/preferences", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email_notifications_enabled: emailNotificationsEnabled,
        }),
      });

      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new ApiError(
          response.status,
          error.title || "Failed to update preferences",
          error.detail
        );
      }

      return response.json();
    },

    /** Price drop emails and pushes, for all of the account's trips. */
    async setNotifications(wanted: { email?: boolean; push?: boolean }): Promise<void> {
      const response = await fetchWithAuth("/v1/users/preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email_notifications_enabled: wanted.email,
          push_notifications_enabled: wanted.push,
        }),
      });
      if (!response.ok) {
        throw problemError(response, await response.json().catch(() => ({})), "Failed to save your alerts");
      }
    },

    /** Save whether the AI companies may receive this user's messages and trips. */
    async setAiSharing(allowed: boolean): Promise<void> {
      const response = await fetchWithAuth("/v1/users/preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ai_sharing_allowed: allowed }),
      });
      if (!response.ok) {
        throw problemError(response, await response.json().catch(() => ({})), "Failed to save your answer");
      }
    },

    /**
     * Permanently delete the signed-in account and everything tied to it.
     * The API clears the auth cookies on success; the caller signs the user out.
     */
    async deleteAccount(): Promise<void> {
      const response = await fetchWithAuth("/v1/users/me", {
        method: "DELETE",
      });

      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new ApiError(
          response.status,
          error.title || "Failed to delete account",
          error.detail
        );
      }
    },
  },

  /** Comparing dates (`compare_weeks`). Only `start` can spend anything. */
  comparisons: {
    newest: () => compare<ComparisonOut | null>("/newest", "Couldn't load your last comparison"),
    get: (id: string) => compare<ComparisonOut>(`/${id}`, "Couldn't load this comparison"),
    nearby: (tripId: string) => compare<NearbyStart>(`/nearby/${tripId}`, "Couldn't load this trip's dates"),
    cost: (search: ComparisonCreate) => compare<ComparisonCost>("/cost", "Couldn't check what this uses", search),
    start: (search: ComparisonCreate) => compare<ComparisonOut>("", "Couldn't compare these dates", search),
    track: (id: string, week: TrackWeek) => compare<TrackedWeek>(`/${id}/trips`, "Couldn't track these dates", week),
  },

  /** A trip being reviewed before it is tracked (`journeys_v2`). Its prices and picks are read and saved as a trip's. */
  drafts: {
    current: () => draftCall<DraftOut | null>("GET", "", "Couldn't load your draft"),
    /** The same `confirmation` again gives back the draft it made, so a lost answer costs no second check. */
    create: (trip: DraftCreate, confirmation: string) =>
      draftCall<DraftOut>("POST", "", "Couldn't check prices", trip, { "X-Idempotency-Key": confirmation }),
    update: (tripId: string, trip: TripCreate) =>
      draftCall<DraftOut>("PUT", `/${tripId}`, "Couldn't check prices", trip),
    check: (tripId: string) => draftCall<DraftOut>("POST", `/${tripId}/check`, "Couldn't check prices"),
    /** In place of every pick an edit let go. */
    useCheapest: (tripId: string) => draftCall<DraftOut>("POST", `/${tripId}/use-cheapest`, "Couldn't save"),
    discard: (tripId: string) => draftCall<void>("DELETE", `/${tripId}`, "Couldn't discard your draft"),
    /** Starts tracking, and pauses `pauseTripId` in the same save when the plan is full. */
    track: (tripId: string, pauseTripId?: string) =>
      draftCall<DraftTracked>(
        "POST",
        `/${tripId}/track`,
        "Couldn't save",
        pauseTripId ? { pause_trip_id: pauseTripId } : {},
      ),
  },

  features: {
    /**
     * The flags a client reads to decide which screens to show.
     */
    async get(): Promise<{
      multi_city_trips: boolean;
      trip_detail_v2: boolean;
      hotel_cancellation_reminders: boolean;
      compare_weeks: boolean;
      journeys_v2: boolean;
    }> {
      const response = await fetchWithAuth("/v1/features");

      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new ApiError(response.status, error.title || "Failed to load features", error.detail);
      }

      return response.json();
    },
  },

  featureFlags: {
    /**
     * List operator feature flags (admin users only — 403 otherwise).
     */
    async list(): Promise<GeneratedFeatureFlagsResponse> {
      const response = await fetchWithAuth("/v1/feature-flags");

      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new ApiError(
          response.status,
          error.title || "Failed to load feature flags",
          error.detail
        );
      }

      return response.json();
    },

    /**
     * Set a feature flag's enabled state (admin users only).
     */
    async set(name: string, enabled: boolean): Promise<GeneratedFeatureFlagItem> {
      const response = await fetchWithAuth(`/v1/feature-flags/${encodeURIComponent(name)}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ enabled }),
      });

      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new ApiError(
          response.status,
          error.title || "Failed to update feature flag",
          error.detail
        );
      }

      return response.json();
    },
  },

  userAccess: {
    /**
     * List every user with their access state and today's spend, plus the
     * seat and cap summary (admin users only: 403 otherwise).
     */
    async list(): Promise<GeneratedUserAccessResponse> {
      const response = await fetchWithAuth("/v1/user-access");

      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw problemError(response, error, "Failed to load users");
      }

      return response.json();
    },

    /**
     * Approve a user or turn their account off (admin users only). The
     * server's `detail` says why not: 400 for your own account, 409 when all
     * seats are taken.
     */
    async setApproved(userId: string, approved: boolean): Promise<GeneratedUserAccessItem> {
      const response = await fetchWithAuth(`/v1/user-access/${encodeURIComponent(userId)}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ approved }),
      });

      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw problemError(response, error, "Failed to update user");
      }

      return response.json();
    },
  },

  locations: {
    /** Search the static airport list; no request is made. */
    search: searchAirports,
  },

  trips: {
    /**
     * List trips for the current user.
     * @param page - Page number (1-indexed)
     * @param limit - Number of trips per page
     * @param status - Filter by trip status
     */
    async list(
      page = 1,
      limit = 20,
      status?: TripStatus
    ): Promise<GeneratedListTripsResponse> {
      const params = new URLSearchParams();
      params.set("page", String(page));
      params.set("limit", String(limit));
      if (status) {
        params.set("status", status);
      }

      const response = await fetchWithAuth(`/v1/trips?${params.toString()}`);

      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new ApiError(
          response.status,
          error.title || "Failed to load trips",
          error.detail
        );
      }

      return response.json();
    },

    /**
     * Create a new trip.
     * Requires X-Idempotency-Key header for duplicate prevention.
     */
    async create(
      data: TripCreate,
      idempotencyKey: string
    ): Promise<GeneratedCreateTripResponse> {
      const response = await fetchWithAuth("/v1/trips", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify(data),
      });

      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        if (response.status === 400) {
          throw new ApiError(
            400,
            error.title || "Invalid trip data",
            error.detail
          );
        }
        if (response.status === 409) {
          throw new ApiError(
            409,
            error.title || "Duplicate request",
            error.detail
          );
        }
        throw new ApiError(
          response.status,
          error.title || "Failed to create trip",
          error.detail
        );
      }

      return response.json();
    },

    /**
     * Get trip details including preferences and price history.
     */
    async getDetails(
      tripId: string,
      page = 1,
      limit = TRIP_HISTORY_LIMIT
    ): Promise<GeneratedGetTripDetailsResponse> {
      const response = await fetchWithAuth(
        `/v1/trips/${tripId}?page=${page}&limit=${limit}`
      );

      if (!response.ok) {
        if (response.status === 404) {
          throw new ApiError(404, "Trip not found");
        }
        const error = await response.json().catch(() => ({}));
        throw new ApiError(
          response.status,
          error.title || "Failed to load trip",
          error.detail
        );
      }

      return response.json();
    },

    /**
     * Update trip status (pause/resume).
     */
    async updateStatus(
      tripId: string,
      status: "active" | "paused",
      /** With "active": a trip to pause in the same save, when the plan is full. */
      pauseTripId?: string
    ): Promise<boolean> {
      const response = await fetchWithAuth(`/v1/trips/${tripId}/status`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(pauseTripId ? { status, pause_trip_id: pauseTripId } : { status }),
      });

      if (!response.ok) {
        if (response.status === 404) {
          throw new ApiError(404, "Trip not found");
        }
        const error = await response.json().catch(() => ({}));
        throw problemError(response, error, "Failed to update trip status");
      }
      // A trip that was tracked already needs no room, and leaves the other one alone.
      if (!pauseTripId) return false;
      const { meta } = (await response.json()) as ApiResponse<unknown>;
      return meta?.paused_trip_id === pauseTripId;
    },

    /**
     * Delete a trip.
     */
    async delete(tripId: string): Promise<void> {
      const response = await fetchWithAuth(`/v1/trips/${tripId}`, {
        method: "DELETE",
      });

      if (!response.ok) {
        if (response.status === 404) {
          throw new ApiError(404, "Trip not found");
        }
        const error = await response.json().catch(() => ({}));
        throw new ApiError(
          response.status,
          error.title || "Failed to delete trip",
          error.detail
        );
      }
    },

    /**
     * Update an existing trip.
     */
    async update(
      tripId: string,
      data: UpdateTripRequest
    ): Promise<ApiResponse<TripDetail>> {
      const response = await fetchWithAuth(`/v1/trips/${tripId}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(data),
      });

      if (!response.ok) {
        if (response.status === 404) {
          throw new ApiError(404, "Trip not found");
        }
        const error = await response.json().catch(() => ({}));
        if (response.status === 400) {
          throw new ApiError(
            400,
            error.title || "Invalid trip data",
            error.detail
          );
        }
        if (response.status === 409) {
          // A duplicate name, or `side-bought`: the type says which.
          throw new ApiError(
            409,
            error.title || "Duplicate trip name",
            error.detail,
            error.type
          );
        }
        throw new ApiError(
          response.status,
          error.title || "Failed to update trip",
          error.detail
        );
      }

      return response.json();
    },

    /**
     * Remove a flight combination or hotel from a trip's tracking.
     * @param offerKey - The offer's server `stable_key`.
     * Resolves with the exclusion (201, or 200 when it was already removed).
     */
    async excludeOffer(
      tripId: string,
      kind: GeneratedExcludedOfferKind,
      offerKey: string
    ): Promise<ApiResponse<GeneratedExcludedOffer>> {
      const response = await fetchWithAuth(`/v1/trips/${tripId}/excluded-offers`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ kind, offer_key: offerKey }),
      });

      if (!response.ok) {
        if (response.status === 404) {
          throw new ApiError(404, "Trip not found");
        }
        const error = await response.json().catch(() => ({}));
        throw new ApiError(
          response.status,
          error.title || "Failed to remove from tracking",
          error.detail
        );
      }

      return response.json();
    },

    /**
     * Put a removed flight combination or hotel back into a trip's tracking.
     */
    async restoreOffer(tripId: string, exclusionId: string): Promise<void> {
      const response = await fetchWithAuth(
        `/v1/trips/${tripId}/excluded-offers/${exclusionId}`,
        { method: "DELETE" }
      );

      // A 404 is either the trip or the removed offer; the server's detail says which.
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new ApiError(
          response.status,
          error.title || "Failed to restore",
          error.detail
        );
      }
    },

    /**
     * Save the hotel the trip is priced by (an offer's stable_key), or null to
     * track the cheapest. Returns the trip detail as it now stands.
     */
    async pickHotel(tripId: string, key: string | null): Promise<TripDetailResponse> {
      return sendPick(`/v1/trips/${tripId}/hotel-pick`, { key }, "Failed to save the hotel", "PUT");
    },

    /**
     * Pick a flight for one leg (``key`` from the leg's board), or clear the
     * pick with null. Returns the trip detail as it now stands.
     */
    async pickFlight(tripId: string, legId: string, key: string | null): Promise<TripDetailResponse> {
      return sendPick(`/v1/trips/${tripId}/legs/${legId}/pick`, { key }, "Failed to pick the flight");
    },

    /**
     * The sets of flights the chart could draw. `chosen` keeps to some flights,
     * leg id to pick key. Searches nothing.
     */
    async comparedOptions(tripId: string, chosen: Record<string, string>): Promise<GeneratedComparedFlightsOptions> {
      const query = new URLSearchParams(Object.entries(chosen).map(([leg, key]) => ["flight", `${leg}|${key}`]));
      const response = await fetchWithAuth(`/v1/trips/${tripId}/compared-flights/options?${query}`);
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new ApiError(response.status, error.title || "Failed to load flights", error.detail, error.type);
      }
      const envelope: ApiResponse<GeneratedComparedFlightsOptions> = await response.json();
      return envelope.data;
    },

    /** Draw a set of flights on the trip's chart: one pick key for each leg. */
    async addCompared(tripId: string, flights: { leg_id: string; key: string }[]): Promise<TripDetailResponse> {
      return sendPick(`/v1/trips/${tripId}/compared-flights`, { flights }, "Failed to add the flights", "POST");
    },

    async removeCompared(tripId: string, setId: string): Promise<TripDetailResponse> {
      return sendPick(`/v1/trips/${tripId}/compared-flights/${setId}`, undefined, "Failed to remove the flights", "DELETE");
    },

    /** Pick a compared set's flights for the trip. The ones picked until now take its line. */
    async trackCompared(tripId: string, setId: string): Promise<TripDetailResponse> {
      return sendPick(
        `/v1/trips/${tripId}/compared-flights/${setId}/track`,
        undefined,
        "Failed to track the flights",
        "POST",
      );
    },

    /**
     * Book a leg on its own ticket (true) or with the trip's other flights (false).
     */
    async setLegGrouping(tripId: string, legId: string, separate: boolean): Promise<TripDetailResponse> {
      return sendPick(`/v1/trips/${tripId}/legs/${legId}/grouping`, { separate }, "Failed to change the booking");
    },

    /**
     * Who sells the trip's flights or hotel now. A search is made for it, so it
     * can take some seconds and counts toward the user's day.
     */
    async bookingOptions(tripId: string, kind: GeneratedPurchase["kind"]): Promise<GeneratedBookingOptions> {
      const response = await fetchWithAuth(`/v1/trips/${tripId}/booking-options`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind }),
      });
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new ApiError(response.status, error.title || "Failed to find sellers", error.detail, error.type);
      }
      const envelope: ApiResponse<GeneratedBookingOptions> = await response.json();
      return envelope.data;
    },

    /**
     * Mark the trip's flights or hotel as bought: that side stops being
     * tracked and is kept as a record.
     */
    async markBought(
      tripId: string,
      body: GeneratedPurchaseCreate
    ): Promise<ApiResponse<GeneratedPurchase>> {
      const response = await fetchWithAuth(`/v1/trips/${tripId}/purchases`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });

      // 404 trip, 409 already-bought, 422 side-not-tracked or validation.
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new ApiError(
          response.status,
          error.title || "Failed to mark as bought",
          error.detail,
          error.type
        );
      }

      return response.json();
    },

    /**
     * Undo a purchase: the side is tracked again.
     */
    async undoPurchase(tripId: string, purchaseId: string): Promise<void> {
      const response = await fetchWithAuth(
        `/v1/trips/${tripId}/purchases/${purchaseId}`,
        { method: "DELETE" }
      );

      // A 404 is either the trip or the purchase; the server's detail says which.
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new ApiError(
          response.status,
          error.title || "Failed to undo",
          error.detail,
          error.type
        );
      }
    },

    /**
     * Save until when a booked hotel can be cancelled for free, and whether to remind.
     * 409 when it changed since `revision`, 422 for a time that can't be.
     */
    async saveCancellation(tripId: string, purchaseId: string, body: CancellationUpdate): Promise<void> {
      const response = await fetchWithAuth(`/v1/trips/${tripId}/purchases/${purchaseId}/cancellation`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new ApiError(response.status, error.title || "Failed to save the deadline", error.detail, error.type);
      }
    },

    /** Forget the deadline that `revision` names, and its reminders. */
    async removeCancellation(tripId: string, purchaseId: string, revision: string): Promise<void> {
      const response = await fetchWithAuth(
        `/v1/trips/${tripId}/purchases/${purchaseId}/cancellation?revision=${encodeURIComponent(revision)}`,
        { method: "DELETE" },
      );
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new ApiError(response.status, error.title || "Failed to remove the deadline", error.detail, error.type);
      }
    },

    /**
     * Trigger a refresh of all active trips.
     * Returns a refresh_group_id for tracking progress.
     */
    async refreshAll(): Promise<GeneratedRefreshAllResponse> {
      const response = await fetchWithAuth("/v1/trips/refresh-all", {
        method: "POST",
      });

      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        if (response.status === 409) {
          throw new ApiError(
            409,
            error.title || "Refresh already in progress",
            error.detail
          );
        }
        if (response.status === 502) {
          throw new ApiError(
            502,
            error.title || "Failed to start refresh workflow",
            error.detail
          );
        }
        throw problemError(response, error, "Failed to start refresh");
      }

      return response.json();
    },

    /**
     * Get the status of a refresh operation.
     * @param refreshGroupId - The ID returned from refreshAll()
     */
    async getRefreshStatus(
      refreshGroupId: string
    ): Promise<GeneratedGetRefreshStatusResponse> {
      const url = `/v1/trips/refresh-status?refresh_group_id=${encodeURIComponent(refreshGroupId)}`;

      const response = await fetchWithAuth(url);

      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        if (response.status === 404) {
          throw new ApiError(
            404,
            error.title || "Refresh group not found",
            error.detail
          );
        }
        throw new ApiError(
          response.status,
          error.title || "Failed to get refresh status",
          error.detail
        );
      }

      return response.json();
    },

    /**
     * Trigger a refresh for a single trip.
     * @param tripId - The trip ID to refresh
     */
    async refresh(tripId: string): Promise<GeneratedRefreshAllResponse> {
      const response = await fetchWithAuth(`/v1/trips/${tripId}/refresh`, {
        method: "POST",
      });

      if (!response.ok) {
        if (response.status === 404) {
          throw new ApiError(404, "Trip not found");
        }
        const error = await response.json().catch(() => ({}));
        if (response.status === 502) {
          throw new ApiError(
            502,
            error.title || "Failed to start refresh workflow",
            error.detail
          );
        }
        throw problemError(response, error, "Failed to start refresh");
      }

      return response.json();
    },
  },

  insights: {
    /**
     * Per-trip buy-now-or-wait cards for the home page. Every piece of copy
     * on a card comes from the API; render it as text.
     */
    async get(): Promise<ApiResponse<GeneratedInsightsResponse>> {
      const response = await fetchWithAuth("/v1/insights");

      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new ApiError(response.status, "Failed to load insights", error.detail);
      }

      return response.json();
    },

    /**
     * The summary above the cards: the assistant's text, or a plain fallback.
     * Its own call so the cards never wait on the model.
     */
    async summary(): Promise<ApiResponse<GeneratedInsightsSummary>> {
      const response = await fetchWithAuth("/v1/insights/summary");

      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new ApiError(response.status, "Failed to load the insights summary", error.detail);
      }

      return response.json();
    },
  },

  chat: {
    /**
     * List the current user's conversations.
     * @param limit - Maximum number of conversations to return (default: 20)
     */
    async listConversations(limit = 20): Promise<ConversationListResponse> {
      const params = new URLSearchParams();
      params.set("limit", String(limit));

      const response = await fetchWithAuth(`/v1/chat/conversations?${params.toString()}`);

      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new ApiError(
          response.status,
          error.title || "Failed to load conversations",
          error.detail
        );
      }

      return response.json();
    },

    /**
     * Get a conversation with its message history.
     * @param threadId - Conversation UUID
     */
    async getConversation(threadId: string): Promise<ConversationDetailResponse> {
      const response = await fetchWithAuth(`/v1/chat/conversations/${threadId}`);

      if (!response.ok) {
        if (response.status === 404) {
          throw new ApiError(404, "Conversation not found");
        }
        const error = await response.json().catch(() => ({}));
        throw new ApiError(
          response.status,
          error.title || "Failed to load conversation",
          error.detail
        );
      }

      return response.json();
    },

    /**
     * Submit form data to complete a pending tool execution (elicitation).
     * @param toolCallId - The ID of the tool call requiring elicitation
     * @param threadId - The conversation thread ID
     * @param toolName - The name of the tool being executed
     * @param data - Form data to submit for tool execution
     * @returns Streaming response with tool result
     */
    async submitElicitation(
      toolCallId: string,
      threadId: string,
      toolName: string,
      data: Record<string, unknown>
    ): Promise<Response> {
      const response = await fetchWithAuth(
        `/v1/chat/elicitation/${encodeURIComponent(toolCallId)}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            thread_id: threadId,
            tool_name: toolName,
            data: data,
          }),
        }
      );

      if (!response.ok) {
        if (response.status === 404) {
          throw new ApiError(404, "Elicitation not found or expired");
        }
        if (response.status === 400) {
          const error = await response.json().catch(() => ({}));
          throw new ApiError(
            400,
            error.title || "Invalid elicitation data",
            error.detail
          );
        }
        const error = await response.json().catch(() => ({}));
        throw problemError(response, error, "Failed to submit elicitation");
      }

      return response;
    },
  },
};
