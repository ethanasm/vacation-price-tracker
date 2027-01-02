/** The flags a client reads to decide which screens to show. */
export interface ClientFeatures {
  multiCityTrips: boolean;
  /** The redesigned trip page. */
  tripDetailV2: boolean;
  /** Saving a booked hotel's cancellation deadline. */
  cancellationReminders: boolean;
  /** The Best Week Finder and Nearby Dates. */
  compareWeeks: boolean;
  /** The trips list, New trip and Review prices of Release 1. */
  journeysV2: boolean;
}

/** What the app reads from `/v1/features`. An older server leaves the newer ones out. */
export interface FeaturesResponse {
  multi_city_trips: boolean;
  trip_detail_v2?: boolean;
  hotel_cancellation_reminders?: boolean;
  compare_weeks?: boolean;
  journeys_v2?: boolean;
}

export const FEATURES_KEY = ['features'] as const;

/** Off until the server answers, so a slow or failed read never shows a half-built screen. */
export function featuresFromResponse(data: FeaturesResponse | undefined): ClientFeatures {
  return {
    multiCityTrips: data?.multi_city_trips === true,
    tripDetailV2: data?.trip_detail_v2 === true,
    cancellationReminders: data?.hotel_cancellation_reminders === true,
    compareWeeks: data?.compare_weeks === true,
    journeysV2: data?.journeys_v2 === true,
  };
}
