/** The flags a client reads to decide which screens to show. */
export interface ClientFeatures {
  multiCityTrips: boolean;
  /** The redesigned trip page. */
  tripDetailV2: boolean;
  /** The Best Week Finder and Nearby Dates. */
  compareWeeks: boolean;
}

/** What the app reads from `/v1/features`. An older server leaves the newer ones out. */
export interface FeaturesResponse {
  multi_city_trips: boolean;
  trip_detail_v2?: boolean;
  compare_weeks?: boolean;
}

export const FEATURES_KEY = ['features'] as const;

/** Off until the server answers, so a slow or failed read never shows a half-built screen. */
export function featuresFromResponse(data: FeaturesResponse | undefined): ClientFeatures {
  return {
    multiCityTrips: data?.multi_city_trips === true,
    tripDetailV2: data?.trip_detail_v2 === true,
    compareWeeks: data?.compare_weeks === true,
  };
}
