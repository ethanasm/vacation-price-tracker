/**
 * Typed REST client for the VPT FastAPI backend (/v1/*). Bearer-JWT auth with
 * refresh-on-401 + single retry. Mirrors the contract of apps/web/src/lib/api.ts
 * but uses an Authorization header (not cookies) because mobile authenticates
 * with the JWT pair minted by POST /v1/auth/mobile-token (see lib/auth).
 *
 * Responses are wrapped in VPT's APIResponse<T> envelope `{ data, meta }`; the
 * typed methods unwrap and return `data`.
 */
import type { components } from './types';
import { logClientEvent } from '../telemetry';
import type { FeaturesResponse } from '../features';
import type { Plan } from '../plan';
import { ApiError, AuthError, NetworkError } from './errors';

export type TripStatus = components['schemas']['TripStatus'];
export type TripSummary = components['schemas']['TripResponse'];
export type TripDetail = components['schemas']['TripDetail'];
export type TripDetailResponse = components['schemas']['TripDetailResponse'];
export type TripCreate = components['schemas']['TripCreate'];
export type TripUpdate = components['schemas']['TripUpdate'];
export type PriceSnapshot = components['schemas']['PriceSnapshotResponse'];
export type RefreshStartResponse = components['schemas']['RefreshStartResponse'];
export type RefreshStatusResponse = components['schemas']['RefreshStatusResponse'];
export type UserResponse = components['schemas']['UserResponse'];
/** Who is signed in. `locked`: the app is closed to them until they subscribe. */
export type CurrentUser = UserResponse & Partial<Pick<components['schemas']['CurrentUserResponse'], 'locked'>>;
export type FeatureFlagItem = components['schemas']['FeatureFlagItem'];
export type FeatureFlagsResponse = components['schemas']['FeatureFlagsResponse'];
/** One user's access state and spend today (admin Users card). */
export type UserAccessItem = components['schemas']['UserAccessItem'];
export type UserAccessResponse = components['schemas']['UserAccessResponse'];
/** A flight combination or hotel removed from a trip's tracking. */
export type ExcludedOffer = components['schemas']['ExcludedOffer'];
export type ExcludedOfferKind = ExcludedOffer['kind'];
/** A side of a trip the user bought: no longer tracked, kept as a record. */
export type Purchase = components['schemas']['Purchase'];
export type PurchaseKind = Purchase['kind'];
export type ComparedFlightsOptions = components['schemas']['ComparedFlightsOptions'];
export type BookingOptions = components['schemas']['BookingOptions'];
export type BookingTicket = components['schemas']['BookingTicket'];
export type BookingOption = components['schemas']['BookingOption'];
export type PurchaseCreate = components['schemas']['PurchaseCreate'];
/** Until when a booked hotel can be cancelled for free, as the user saved it. */
export type HotelCancellation = components['schemas']['HotelCancellationOut'];
export type CancellationUpdate = components['schemas']['CancellationUpdate'];
/** How the trip's alert applies now that a side is bought (read-time, display only). */
export type AlertAdjustment = components['schemas']['AlertAdjustment'];

export type Comparison = components['schemas']['ComparisonOut'];
export type ComparisonSearch = components['schemas']['ComparisonCreate'];
export type ComparisonCost = components['schemas']['ComparisonCost'];
export type NearbyStart = components['schemas']['NearbyStart'];
export type TrackWeek = components['schemas']['TrackWeek'];
export type TrackedWeek = components['schemas']['TrackedWeek'];

/** A trip being priced, not tracked yet. */
export type TripDraft = components['schemas']['DraftOut'];
export type DraftCreate = components['schemas']['DraftCreate'];
export type DraftTracked = components['schemas']['DraftTracked'];

export type DeviceTokenRegister = components['schemas']['DeviceTokenRegister'];

export type InsightsResponse = components['schemas']['InsightsResponse'];
export type TripInsight = components['schemas']['TripInsight'];
export type SideInsight = components['schemas']['SideInsight'];
export type SparkPoint = components['schemas']['SparkPoint'];
export type InsightsSummary = components['schemas']['InsightsSummary'];

/** Snapshot history window for trip detail: the API maximum (kept equal to web). */
export const TRIP_HISTORY_LIMIT = 100;

/** Editable per-user preferences; omitted fields stay unchanged. */
export interface UserPreferencesUpdate {
  email_notifications_enabled?: boolean;
  push_notifications_enabled?: boolean;
  /** Whether AI companies may receive this user's messages and trips. */
  ai_sharing_allowed?: boolean;
}

/**
 * PATCH /v1/users/preferences response. Hand-typed (mirroring
 * apps/api/app/routers/users.py UserPreferencesResponse) because the generated
 * types.ts predates that route.
 */
export interface UserPreferencesResponse {
  id: string;
  email: string;
  email_notifications_enabled: boolean;
  push_notifications_enabled: boolean;
  ai_sharing_allowed: boolean | null;
}

export interface ApiClientOptions {
  baseUrl: string;
  getToken: () => string | null;
  refresh: () => Promise<boolean>;
  /** Any answer says the caller has to subscribe first. */
  onLocked?: () => void;
  fetchImpl?: typeof fetch;
}

export interface ApiClient {
  listTrips(params?: { page?: number; limit?: number; status?: TripStatus }): Promise<TripSummary[]>;
  getTrip(id: string): Promise<TripDetailResponse>;
  createTrip(body: TripCreate, idempotencyKey: string): Promise<TripDetail>;
  updateTrip(id: string, body: TripUpdate): Promise<TripDetail>;
  /** With `pauseTripId`, that trip is paused in the same save, or neither changes. */
  /** Whether `pauseTripId` is paused now. A trip that was tracked already needs no room, and leaves it alone. */
  updateTripStatus(id: string, status: 'active' | 'paused', pauseTripId?: string): Promise<boolean>;
  deleteTrip(id: string): Promise<void>;
  refreshTrip(id: string): Promise<RefreshStartResponse>;
  /** Checks every tracked trip. */
  refreshAll(): Promise<RefreshStartResponse>;
  getRefreshStatus(refreshGroupId: string): Promise<RefreshStatusResponse>;
  excludeOffer(tripId: string, kind: ExcludedOfferKind, offerKey: string): Promise<ExcludedOffer>;
  restoreOffer(tripId: string, exclusionId: string): Promise<void>;
  /** Who sells the trip's flights or hotel now. A search is made for it, so it can take some seconds. */
  bookingOptions(tripId: string, kind: PurchaseKind): Promise<BookingOptions>;
  markBought(tripId: string, body: PurchaseCreate): Promise<Purchase>;
  undoPurchase(tripId: string, purchaseId: string): Promise<void>;
  /** 409 when it changed since `body.revision`, 422 for a time that can't be. */
  saveCancellation(tripId: string, purchaseId: string, body: CancellationUpdate): Promise<void>;
  /** Forget the deadline that `revision` names, and its reminders. */
  removeCancellation(tripId: string, purchaseId: string, revision: string): Promise<void>;
  /** Comparing dates (`compare_weeks`). Only `start` can spend anything. */
  comparisons: {
    newest(): Promise<Comparison | null>;
    get(id: string): Promise<Comparison>;
    nearby(tripId: string): Promise<NearbyStart>;
    cost(search: ComparisonSearch): Promise<ComparisonCost>;
    start(search: ComparisonSearch): Promise<Comparison>;
    track(id: string, week: TrackWeek): Promise<TrackedWeek>;
  };
  /** Pricing a trip before tracking it (`journeys_v2`). One draft at a time. */
  drafts: {
    current(): Promise<TripDraft | null>;
    /** The same `confirmation` again gives back the draft it made, so a lost answer costs no second check. */
    create(body: DraftCreate, confirmation: string): Promise<TripDraft>;
    update(id: string, body: TripCreate): Promise<TripDraft>;
    /** In place of every pick an edit let go. */
    useCheapest(id: string): Promise<TripDraft>;
    check(id: string): Promise<TripDraft>;
    discard(id: string): Promise<void>;
    /** With `pauseTripId`, that trip is paused in the same save, or neither changes. */
    track(id: string, pauseTripId?: string): Promise<DraftTracked>;
  };
  getInsights(): Promise<InsightsResponse>;
  getInsightsSummary(): Promise<InsightsSummary>;
  sendChatMessage(body: { message: string; thread_id?: string; trip_id?: string }): Promise<Response>;
  /** Answer the form a chat tool asked for; streams the tool's result and the assistant's reply. */
  submitChatForm(
    toolCallId: string,
    body: { thread_id: string; tool_name: string; data: Record<string, unknown> },
  ): Promise<Response>;
  getMe(): Promise<CurrentUser>;
  getPlan(): Promise<Plan>;
  /** Read again from the stores what this account has paid for: after a purchase or a restore. */
  refreshBilling(): Promise<void>;
  updatePreferences(prefs: UserPreferencesUpdate): Promise<UserPreferencesResponse>;
  getFeatures(): Promise<FeaturesResponse>;
  /** Save the hotel the trip is priced by (an offer's stable_key), or null to track the cheapest. */
  pickHotel(tripId: string, key: string | null): Promise<TripDetailResponse>;
  pickFlight(tripId: string, legId: string, key: string | null): Promise<TripDetailResponse>;
  setLegGrouping(tripId: string, legId: string, separate: boolean): Promise<TripDetailResponse>;
  /** The sets of flights the chart could draw. `chosen` keeps to some flights, leg id to pick key. */
  comparedOptions(tripId: string, chosen: Record<string, string>): Promise<ComparedFlightsOptions>;
  /** Draw a set of flights on the trip's chart: one pick key for each leg. */
  addCompared(tripId: string, flights: { leg_id: string; key: string }[]): Promise<TripDetailResponse>;
  removeCompared(tripId: string, setId: string): Promise<TripDetailResponse>;
  /** Pick a compared set's flights for the trip. The ones picked until now take its line. */
  trackCompared(tripId: string, setId: string): Promise<TripDetailResponse>;
  /** Register this device's Expo push token for the signed-in user (upsert). */
  registerDeviceToken(body: DeviceTokenRegister): Promise<void>;
  /** Stop pushes to this device; a no-op when it isn't registered. */
  unregisterDeviceToken(body: DeviceTokenRegister): Promise<void>;
  /** Permanently delete the signed-in account and everything tied to it. */
  deleteAccount(): Promise<void>;
  listFeatureFlags(): Promise<FeatureFlagItem[]>;
  setFeatureFlag(name: string, enabled: boolean): Promise<FeatureFlagItem>;
  listUserAccess(): Promise<UserAccessResponse>;
  setUserApproved(userId: string, approved: boolean): Promise<UserAccessItem>;
}

interface Envelope<T> {
  data: T;
  meta?: Record<string, unknown> | null;
}

const cancellationPath = (tripId: string, purchaseId: string) =>
  `/v1/trips/${encodeURIComponent(tripId)}/purchases/${encodeURIComponent(purchaseId)}/cancellation`;

export function createApiClient(opts: ApiClientOptions): ApiClient {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const base = opts.baseUrl.replace(/\/+$/, '');

  function buildHeaders(extra?: Record<string, string>): Headers {
    const headers = new Headers(extra);
    const token = opts.getToken();
    if (token) headers.set('authorization', `Bearer ${token}`);
    return headers;
  }

  // Single-flight refresh: concurrent 401s (parallel requests) must share ONE
  // refresh call. The backend rotates the refresh token on every use, so a
  // second parallel refresh would send an already-rotated token and 401 →
  // spurious sign-out. Coalesce them onto the same in-flight promise.
  let refreshInFlight: Promise<boolean> | null = null;
  function refreshOnce(): Promise<boolean> {
    if (!refreshInFlight) {
      refreshInFlight = Promise.resolve(opts.refresh()).finally(() => {
        refreshInFlight = null;
      });
    }
    return refreshInFlight;
  }

  /** Fetch with refresh-on-401 + single retry. Returns the raw Response. */
  async function request(path: string, init: RequestInit): Promise<Response> {
    const url = `${base}${path}`;
    const baseHeaders = init.headers instanceof Headers ? init.headers : new Headers(init.headers);

    let res: Response;
    try {
      res = await fetchImpl(url, { ...init, headers: baseHeaders });
    } catch {
      logClientEvent('api.network_error', {
        message: `Network error for ${path}`,
        context: { path },
      });
      throw new NetworkError();
    }

    if (res.status === 401) {
      const ok = await refreshOnce();
      if (!ok) {
        // warn, not error: routine session expiry, but worth charting (this is
        // how showbook spotted its mobile auth-churn via mobile.trpc.error).
        logClientEvent('api.auth_expired', {
          message: 'Session expired and token refresh failed',
          level: 'warn',
          context: { path, status: 401 },
        });
        throw new AuthError('Session expired. Please sign in again.');
      }
      // Rebuild headers so the refreshed bearer token is attached.
      const retryHeaders = buildHeaders();
      for (const [k, v] of baseHeaders.entries()) {
        if (k.toLowerCase() !== 'authorization') retryHeaders.set(k, v);
      }
      try {
        res = await fetchImpl(url, { ...init, headers: retryHeaders });
      } catch {
        logClientEvent('api.network_error', {
          message: `Network error for ${path} (post-refresh retry)`,
          context: { path },
        });
        throw new NetworkError();
      }
      if (res.status === 401) {
        logClientEvent('api.auth_expired', {
          message: 'Still unauthorized after token refresh',
          level: 'warn',
          context: { path, status: 401 },
        });
        throw new AuthError('Authentication failed after token refresh.');
      }
    }

    // The trial or the subscription ended while the app was open.
    if (res.status === 403 && opts.onLocked) {
      const problem = (await res.clone().json().catch(() => null)) as { type?: unknown } | null;
      if (typeof problem?.type === 'string' && problem.type.endsWith('/subscription-required')) opts.onLocked();
    }

    return res;
  }

  /** Throws ApiError (reporting telemetry) when the response is not ok. */
  async function ensureOk(res: Response, path: string): Promise<void> {
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as {
        title?: string;
        detail?: string;
        type?: string;
        limit?: unknown;
        retry_after?: unknown;
        pausing_helps?: unknown;
      };
      // The cost-cap problems (daily-limit-reached, refresh-cooldown) say how
      // long to wait: `retry_after` in the body, else the Retry-After header.
      const headerSeconds = Number(res.headers.get('retry-after') ?? Number.NaN);
      const seconds = typeof body.retry_after === 'number' ? body.retry_after : headerSeconds;
      // Every failed API op reports (the mobile analogue of showbook's
      // errorReporterLink → mobile.trpc.error): server faults at error,
      // client-side 4xx at warn.
      logClientEvent('api.request.failed', {
        message: body.title ?? `Request failed (${res.status})`,
        level: res.status >= 500 ? 'error' : 'warn',
        context: { path, status: res.status },
      });
      throw new ApiError(res.status, body.title ?? `Request failed (${res.status})`, body.detail, body.type, {
        limit: typeof body.limit === 'string' ? body.limit : undefined,
        retryAfter: Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined,
        pausingHelps: body.pausing_helps === true,
      });
    }
  }

  async function requestJson<T>(path: string, init: RequestInit): Promise<T> {
    const res = await request(path, init);
    await ensureOk(res, path);
    return (await res.json()) as T;
  }

  /** One call to `/v1/comparisons`, unwrapped. */
  async function compare<T>(path: string, body?: unknown): Promise<T> {
    const env = await requestJson<Envelope<T>>(
      `/v1/comparisons${path}`,
      body === undefined
        ? { method: 'GET', headers: buildHeaders() }
        : {
            method: 'POST',
            headers: buildHeaders({ 'content-type': 'application/json' }),
            body: JSON.stringify(body),
          },
    );
    return env.data;
  }

  async function draftCall<T>(method: string, path: string, body?: unknown, headers = {}): Promise<T> {
    const env = await requestJson<Envelope<T>>(`/v1/trip-drafts${path}`, {
      method,
      headers: buildHeaders(body === undefined ? undefined : { 'content-type': 'application/json', ...headers }),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return env.data;
  }

  /** POST registers, DELETE unregisters; both take the same body. */
  async function deviceToken(method: 'POST' | 'DELETE', body: DeviceTokenRegister): Promise<void> {
    const path = '/v1/notifications/device-token';
    const res = await request(path, {
      method,
      headers: buildHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify(body),
    });
    await ensureOk(res, path);
  }

  /** A pick or grouping change answers with the whole trip detail, re-priced. */
  async function legPatch(tripId: string, legId: string, action: 'pick' | 'grouping', body: unknown) {
    const env = await requestJson<Envelope<TripDetailResponse>>(
      `/v1/trips/${encodeURIComponent(tripId)}/legs/${encodeURIComponent(legId)}/${action}`,
      {
        method: 'PATCH',
        headers: buildHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify(body),
      },
    );
    return env.data;
  }

  async function compared(tripId: string, method: 'POST' | 'DELETE', path = '', body?: unknown) {
    const env = await requestJson<Envelope<TripDetailResponse>>(
      `/v1/trips/${encodeURIComponent(tripId)}/compared-flights${path}`,
      {
        method,
        headers: buildHeaders(body === undefined ? undefined : { 'content-type': 'application/json' }),
        body: body === undefined ? undefined : JSON.stringify(body),
      },
    );
    return env.data;
  }

  return {
    comparisons: {
      newest: () => compare('/newest'),
      get: (id) => compare(`/${encodeURIComponent(id)}`),
      nearby: (tripId) => compare(`/nearby/${encodeURIComponent(tripId)}`),
      cost: (search) => compare('/cost', search),
      start: (search) => compare('', search),
      track: (id, week) => compare(`/${encodeURIComponent(id)}/trips`, week),
    },

    drafts: {
      current: () => draftCall('GET', ''),
      create: (body, confirmation) => draftCall('POST', '', body, { 'x-idempotency-key': confirmation }),
      update: (id, body) => draftCall('PUT', `/${encodeURIComponent(id)}`, body),
      check: (id) => draftCall('POST', `/${encodeURIComponent(id)}/check`),
      useCheapest: (id) => draftCall('POST', `/${encodeURIComponent(id)}/use-cheapest`),
      discard: async (id) => {
        const path = `/v1/trip-drafts/${encodeURIComponent(id)}`;
        await ensureOk(await request(path, { method: 'DELETE', headers: buildHeaders() }), path);
      },
      track: (id, pauseTripId) =>
        draftCall('POST', `/${encodeURIComponent(id)}/track`, pauseTripId ? { pause_trip_id: pauseTripId } : {}),
    },

    async listTrips(params) {
      const q = new URLSearchParams();
      q.set('page', String(params?.page ?? 1));
      q.set('limit', String(params?.limit ?? 20));
      if (params?.status) q.set('status', params.status);
      const env = await requestJson<Envelope<TripSummary[]>>(`/v1/trips?${q.toString()}`, {
        method: 'GET',
        headers: buildHeaders(),
      });
      return env.data;
    },

    async getTrip(id) {
      const env = await requestJson<Envelope<TripDetailResponse>>(`/v1/trips/${encodeURIComponent(id)}?page=1&limit=${TRIP_HISTORY_LIMIT}`, {
        method: 'GET',
        headers: buildHeaders(),
      });
      return env.data;
    },

    async createTrip(body, idempotencyKey) {
      const env = await requestJson<Envelope<TripDetail>>('/v1/trips', {
        method: 'POST',
        headers: buildHeaders({
          'content-type': 'application/json',
          'x-idempotency-key': idempotencyKey,
        }),
        body: JSON.stringify(body),
      });
      return env.data;
    },

    async updateTrip(id, body) {
      const env = await requestJson<Envelope<TripDetail>>(`/v1/trips/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: buildHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify(body),
      });
      return env.data;
    },

    async updateTripStatus(id, status, pauseTripId) {
      const env = await requestJson<Envelope<TripSummary>>(
        `/v1/trips/${encodeURIComponent(id)}/status`,
        {
          method: 'PATCH',
          headers: buildHeaders({ 'content-type': 'application/json' }),
          body: JSON.stringify(pauseTripId ? { status, pause_trip_id: pauseTripId } : { status }),
        },
      );
      return pauseTripId !== undefined && env.meta?.paused_trip_id === pauseTripId;
    },

    async deleteTrip(id) {
      // 204 No Content on success — don't parse a body.
      const path = `/v1/trips/${encodeURIComponent(id)}`;
      const res = await request(path, { method: 'DELETE', headers: buildHeaders() });
      await ensureOk(res, path);
    },

    async refreshTrip(id) {
      // Starts a PriceCheckWorkflow server-side; poll getRefreshStatus with the
      // returned refresh_group_id to learn when the new snapshot lands.
      const env = await requestJson<Envelope<RefreshStartResponse>>(
        `/v1/trips/${encodeURIComponent(id)}/refresh`,
        { method: 'POST', headers: buildHeaders() },
      );
      return env.data;
    },

    async refreshAll() {
      const env = await requestJson<Envelope<RefreshStartResponse>>('/v1/trips/refresh-all', {
        method: 'POST',
        headers: buildHeaders(),
      });
      return env.data;
    },

    async getRefreshStatus(refreshGroupId) {
      const q = new URLSearchParams({ refresh_group_id: refreshGroupId });
      const env = await requestJson<Envelope<RefreshStatusResponse>>(
        `/v1/trips/refresh-status?${q.toString()}`,
        { method: 'GET', headers: buildHeaders() },
      );
      return env.data;
    },

    async excludeOffer(tripId, kind, offerKey) {
      // Remove a flight combination or hotel from the trip's tracking; offerKey
      // is the offer's server `stable_key`. 201, or 200 when already removed.
      const env = await requestJson<Envelope<ExcludedOffer>>(
        `/v1/trips/${encodeURIComponent(tripId)}/excluded-offers`,
        {
          method: 'POST',
          headers: buildHeaders({ 'content-type': 'application/json' }),
          body: JSON.stringify({ kind, offer_key: offerKey }),
        },
      );
      return env.data;
    },

    async restoreOffer(tripId, exclusionId) {
      // 204 No Content on success. A 404 is either the trip or the removed
      // offer; the server's detail says which, so it passes through as-is.
      const path = `/v1/trips/${encodeURIComponent(tripId)}/excluded-offers/${encodeURIComponent(exclusionId)}`;
      const res = await request(path, { method: 'DELETE', headers: buildHeaders() });
      await ensureOk(res, path);
    },

    async bookingOptions(tripId, kind) {
      const env = await requestJson<Envelope<BookingOptions>>(
        `/v1/trips/${encodeURIComponent(tripId)}/booking-options`,
        {
          method: 'POST',
          headers: buildHeaders({ 'content-type': 'application/json' }),
          body: JSON.stringify({ kind }),
        },
      );
      return env.data;
    },

    async markBought(tripId, body) {
      // Mark the trip's flights or hotel as bought: that side stops being
      // tracked and the purchase is kept as a record. 409 already-bought,
      // 422 side-not-tracked.
      const env = await requestJson<Envelope<Purchase>>(
        `/v1/trips/${encodeURIComponent(tripId)}/purchases`,
        {
          method: 'POST',
          headers: buildHeaders({ 'content-type': 'application/json' }),
          body: JSON.stringify(body),
        },
      );
      return env.data;
    },

    async undoPurchase(tripId, purchaseId) {
      // 204 No Content: the side is tracked again. A 404 passes through; the
      // caller treats a missing purchase as already undone (isUndoGone).
      const path = `/v1/trips/${encodeURIComponent(tripId)}/purchases/${encodeURIComponent(purchaseId)}`;
      const res = await request(path, { method: 'DELETE', headers: buildHeaders() });
      await ensureOk(res, path);
    },

    async saveCancellation(tripId, purchaseId, body) {
      const path = cancellationPath(tripId, purchaseId);
      const res = await request(path, {
        method: 'PUT',
        headers: buildHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify(body),
      });
      await ensureOk(res, path);
    },

    async removeCancellation(tripId, purchaseId, revision) {
      const path = `${cancellationPath(tripId, purchaseId)}?revision=${encodeURIComponent(revision)}`;
      const res = await request(path, { method: 'DELETE', headers: buildHeaders() });
      await ensureOk(res, path);
    },

    async getInsights() {
      // Home insight cards: one per active upcoming trip, copy written by the API.
      const env = await requestJson<Envelope<InsightsResponse>>('/v1/insights', {
        method: 'GET',
        headers: buildHeaders(),
      });
      return env.data;
    },

    async getInsightsSummary() {
      // Its own call so the cards never wait on the LLM. An LLM problem is
      // still a 200 with the fallback text.
      const env = await requestJson<Envelope<InsightsSummary>>('/v1/insights/summary', {
        method: 'GET',
        headers: buildHeaders(),
      });
      return env.data;
    },

    async sendChatMessage(body) {
      // Returns the raw SSE Response — the chat screen (P3) consumes the
      // text/event-stream chunks. /v1/chat/messages streams, it is not enveloped.
      // A refusal arrives as problem JSON before any stream starts (429
      // daily-limit-reached, 503 feature-disabled / meter-unavailable), so a
      // non-ok response throws ApiError like every other call.
      const path = '/v1/chat/messages';
      const res = await request(path, {
        method: 'POST',
        headers: buildHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify(body),
      });
      await ensureOk(res, path);
      return res;
    },

    async submitChatForm(toolCallId, body) {
      // The same raw SSE stream and refusals as sendChatMessage.
      const path = `/v1/chat/elicitation/${encodeURIComponent(toolCallId)}`;
      const res = await request(path, {
        method: 'POST',
        headers: buildHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify(body),
      });
      await ensureOk(res, path);
      return res;
    },

    // The auth/user/flag endpoints below return their models directly (no
    // {data} envelope), matching the web client (apps/web/src/lib/api.ts).
    async getMe() {
      return requestJson<CurrentUser>('/v1/auth/me', {
        method: 'GET',
        headers: buildHeaders(),
      });
    },

    async getPlan() {
      return requestJson<Plan>('/v1/account/plan', { method: 'GET', headers: buildHeaders() });
    },

    async refreshBilling() {
      const path = '/v1/billing/refresh';
      const res = await request(path, { method: 'POST', headers: buildHeaders() });
      await ensureOk(res, path);
    },

    async updatePreferences(prefs) {
      return requestJson<UserPreferencesResponse>('/v1/users/preferences', {
        method: 'PATCH',
        headers: buildHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify(prefs),
      });
    },

    async getFeatures() {
      return requestJson<FeaturesResponse>('/v1/features', {
        method: 'GET',
        headers: buildHeaders(),
      });
    },

    async pickHotel(tripId, key) {
      const env = await requestJson<Envelope<TripDetailResponse>>(`/v1/trips/${encodeURIComponent(tripId)}/hotel-pick`, {
        method: 'PUT',
        headers: buildHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({ key }),
      });
      return env.data;
    },

    async pickFlight(tripId, legId, key) {
      return legPatch(tripId, legId, 'pick', { key });
    },

    async setLegGrouping(tripId, legId, separate) {
      return legPatch(tripId, legId, 'grouping', { separate });
    },

    async comparedOptions(tripId, chosen) {
      const query = Object.entries(chosen)
        .map(([leg, key]) => `flight=${encodeURIComponent(`${leg}|${key}`)}`)
        .join('&');
      const env = await requestJson<Envelope<ComparedFlightsOptions>>(
        `/v1/trips/${encodeURIComponent(tripId)}/compared-flights/options${query ? `?${query}` : ''}`,
        { method: 'GET', headers: buildHeaders() },
      );
      return env.data;
    },

    async addCompared(tripId, flights) {
      return compared(tripId, 'POST', '', { flights });
    },

    async removeCompared(tripId, setId) {
      return compared(tripId, 'DELETE', `/${encodeURIComponent(setId)}`);
    },

    async trackCompared(tripId, setId) {
      return compared(tripId, 'POST', `/${encodeURIComponent(setId)}/track`);
    },

    async registerDeviceToken(body) {
      await deviceToken('POST', body);
    },

    async unregisterDeviceToken(body) {
      await deviceToken('DELETE', body);
    },

    async deleteAccount() {
      // 204 No Content on success. The caller signs out afterwards: the
      // server has already revoked every refresh token for this account.
      const path = '/v1/users/me';
      const res = await request(path, { method: 'DELETE', headers: buildHeaders() });
      await ensureOk(res, path);
    },

    async listFeatureFlags() {
      const res = await requestJson<FeatureFlagsResponse>('/v1/feature-flags', {
        method: 'GET',
        headers: buildHeaders(),
      });
      return res.flags;
    },

    async setFeatureFlag(name, enabled) {
      return requestJson<FeatureFlagItem>(`/v1/feature-flags/${encodeURIComponent(name)}`, {
        method: 'PATCH',
        headers: buildHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({ enabled }),
      });
    },

    // Admin only (403 otherwise), same as the flag calls above.
    async listUserAccess() {
      return requestJson<UserAccessResponse>('/v1/user-access', {
        method: 'GET',
        headers: buildHeaders(),
      });
    },

    async setUserApproved(userId, approved) {
      // The server's detail says why not: 400 for your own account, 409 when
      // all seats are taken.
      return requestJson<UserAccessItem>(`/v1/user-access/${encodeURIComponent(userId)}`, {
        method: 'PATCH',
        headers: buildHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({ approved }),
      });
    },
  };
}
