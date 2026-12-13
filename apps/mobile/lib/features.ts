/** The flags a client reads to decide which screens to show. */
export interface ClientFeatures {
  multiCityTrips: boolean;
}

export const FEATURES_KEY = ['features'] as const;

/** Off until the server answers, so a slow or failed read never shows a half-built screen. */
export function featuresFromResponse(data: { multi_city_trips: boolean } | undefined): ClientFeatures {
  return { multiCityTrips: data?.multi_city_trips === true };
}
