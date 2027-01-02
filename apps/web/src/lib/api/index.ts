/**
 * Re-export generated API types with cleaner names.
 *
 * Generated types live in ./types.ts (auto-generated from OpenAPI spec).
 * This file provides convenience exports for common types.
 *
 * To regenerate types: pnpm run generate:api-types
 */

import type { components, operations } from "./types";

// =============================================================================
// Schema Types (from components.schemas)
// =============================================================================

// User
export type UserResponse = components["schemas"]["UserResponse"];
export type CurrentUserResponse = components["schemas"]["CurrentUserResponse"];

// Sign-in
export type SignInOptions = components["schemas"]["SignInOptions"];

// Feature flags (admin users)
export type FeatureFlagItem = components["schemas"]["FeatureFlagItem"];
export type FeatureFlagsResponse = components["schemas"]["FeatureFlagsResponse"];

export type UserAccessItem = components["schemas"]["UserAccessItem"];
export type UserAccessResponse = components["schemas"]["UserAccessResponse"];

// Trip types
export type TripStatus = components["schemas"]["TripStatus"];
export type TripCreate = components["schemas"]["TripCreate"];
export type TripResponse = components["schemas"]["TripResponse"];
export type TripDetail = components["schemas"]["TripDetail"];
export type TripDetailResponse = components["schemas"]["TripDetailResponse"];
export type TripStatusUpdate = components["schemas"]["TripStatusUpdate"];

// Preferences
export type FlightPrefs = components["schemas"]["FlightPrefs"];
export type HotelPrefs = components["schemas"]["HotelPrefs"];
export type NotificationPrefsInput = components["schemas"]["NotificationPrefs-Input"];
export type NotificationPrefsOutput = components["schemas"]["NotificationPrefs-Output"];

// Enums
export type CabinClass = components["schemas"]["CabinClass"];
export type StopsMode = components["schemas"]["StopsMode"];
export type RoomSelectionMode = components["schemas"]["RoomSelectionMode"];
export type ThresholdType = components["schemas"]["ThresholdType"];

// Price snapshots and offers
export type PriceSnapshotResponse = components["schemas"]["PriceSnapshotResponse"];
export type FlightSegment = components["schemas"]["FlightSegment"];
export type FlightItinerary = components["schemas"]["FlightItinerary"];
export type FlightOffer = components["schemas"]["FlightOffer"];
export type HotelOffer = components["schemas"]["HotelOffer"];
export type RouteInsights = components["schemas"]["RouteInsights"];

// Flight combinations and hotels a user removed from a trip's tracking
export type ExcludedOffer = components["schemas"]["ExcludedOffer"];
export type ExcludedOfferKind = ExcludedOffer["kind"];

// A side of a trip the user bought, and how the alert applies around it
export type Purchase = components["schemas"]["Purchase"];
export type PurchaseCreate = components["schemas"]["PurchaseCreate"];
export type PurchaseKind = Purchase["kind"];

// The Book step: who sells a trip's flights or hotel now
export type ComparedFlightsOptions = components["schemas"]["ComparedFlightsOptions"];
export type BookingOptions = components["schemas"]["BookingOptions"];
export type BookingTicket = components["schemas"]["BookingTicket"];
export type BookingOption = components["schemas"]["BookingOption"];
export type AlertAdjustment = components["schemas"]["AlertAdjustment"];

// Comparing dates: the Best Week Finder and Nearby Dates
export type ComparisonOut = components["schemas"]["ComparisonOut"];
export type ComparisonCreate = components["schemas"]["ComparisonCreate"];
export type DraftCreate = components["schemas"]["DraftCreate"];
export type DraftOut = components["schemas"]["DraftOut"];
export type DraftTracked = components["schemas"]["DraftTracked"];
export type ComparisonCost = components["schemas"]["ComparisonCost"];
export type NearbyStart = components["schemas"]["NearbyStart"];
export type TrackWeek = components["schemas"]["TrackWeek"];
export type TrackedWeek = components["schemas"]["TrackedWeek"];

// Home page insights: per-trip buy-now-or-wait cards and the summary above them
export type InsightsResponse = components["schemas"]["InsightsResponse"];
export type TripInsight = components["schemas"]["TripInsight"];
export type SideInsight = components["schemas"]["SideInsight"];
export type SparkPoint = components["schemas"]["SparkPoint"];
export type RouteBand = components["schemas"]["RouteBand"];
export type InsightsSummary = components["schemas"]["InsightsSummary"];

// Refresh types
export type RefreshStartResponse = components["schemas"]["RefreshStartResponse"];
export type RefreshStatusResponse = components["schemas"]["RefreshStatusResponse"];

// API Response wrappers
export type APIResponse<T> = {
  data: T;
  meta?: { [key: string]: unknown } | null;
};

// =============================================================================
// Operation Types (request/response shapes for each endpoint)
// =============================================================================

// List trips
export type ListTripsParams = operations["list_trips_v1_trips_get"]["parameters"]["query"];
export type ListTripsResponse = operations["list_trips_v1_trips_get"]["responses"]["200"]["content"]["application/json"];

// Create trip
export type CreateTripRequest = operations["create_trip_v1_trips_post"]["requestBody"]["content"]["application/json"];
export type CreateTripResponse = operations["create_trip_v1_trips_post"]["responses"]["201"]["content"]["application/json"];

// Get trip details
export type GetTripDetailsParams = operations["get_trip_details_v1_trips__trip_id__get"]["parameters"]["query"];
export type GetTripDetailsResponse = operations["get_trip_details_v1_trips__trip_id__get"]["responses"]["200"]["content"]["application/json"];

// Refresh all trips
export type RefreshAllResponse = operations["refresh_all_trips_v1_trips_refresh_all_post"]["responses"]["200"]["content"]["application/json"];

// Refresh status
export type RefreshStatusParams = operations["refresh_status_v1_trips_refresh_status_get"]["parameters"]["query"];
export type GetRefreshStatusResponse = operations["refresh_status_v1_trips_refresh_status_get"]["responses"]["200"]["content"]["application/json"];

// Update trip status
export type UpdateTripStatusRequest = operations["update_trip_status_v1_trips__trip_id__status_patch"]["requestBody"]["content"]["application/json"];
export type UpdateTripStatusResponse = operations["update_trip_status_v1_trips__trip_id__status_patch"]["responses"]["200"]["content"]["application/json"];

