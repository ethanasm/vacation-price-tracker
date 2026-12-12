/**
 * Web states audited by `responsive-audit.spec.ts`: one entry per state in the
 * mockup route list that maps to a real route and data shape.
 *
 * `fixture` names a file in `e2e/fixtures/audit/` (without `.json`). It holds
 * `{ session, mocks[] }`: whether to sign the context in, and the API
 * responses to serve (`hold: true` keeps a request pending forever, which is
 * how the loading states are captured).
 *
 * `owner` is the Phase 2 task that clears this route's audit failures.
 */
export const AUDIT_TRIP_ID = "trip-audit-1";

export const AUDIT_ROUTES: { id: string; path: string; fixture: string; owner: string }[] = [
  { id: "signin", path: "/", fixture: "signin", owner: "P2-A" },
  { id: "denied", path: "/access-denied", fixture: "denied", owner: "P2-A" },
  { id: "trips-data", path: "/trips", fixture: "trips-data", owner: "P2-B" },
  { id: "trips-empty", path: "/trips", fixture: "trips-empty", owner: "P2-B" },
  { id: "trips-loading", path: "/trips", fixture: "trips-loading", owner: "P2-B" },
  { id: "trip-round", path: `/trips/${AUDIT_TRIP_ID}`, fixture: "trip-round", owner: "P2-D" },
  { id: "trip-oneway", path: `/trips/${AUDIT_TRIP_ID}`, fixture: "trip-oneway", owner: "P2-D" },
  { id: "trip-flights-only", path: `/trips/${AUDIT_TRIP_ID}`, fixture: "trip-flights-only", owner: "P2-D" },
  { id: "trip-hotel-only", path: `/trips/${AUDIT_TRIP_ID}`, fixture: "trip-hotel-only", owner: "P2-D" },
  { id: "trip-flights-bought", path: `/trips/${AUDIT_TRIP_ID}`, fixture: "trip-flights-bought", owner: "P2-D" },
  { id: "trip-booked", path: `/trips/${AUDIT_TRIP_ID}`, fixture: "trip-booked", owner: "P2-D" },
  { id: "trip-no-prices", path: `/trips/${AUDIT_TRIP_ID}`, fixture: "trip-no-prices", owner: "P2-D" },
  { id: "new", path: "/trips/new", fixture: "new", owner: "P2-E" },
  { id: "edit", path: `/trips/${AUDIT_TRIP_ID}/edit`, fixture: "edit", owner: "P2-E" },
  { id: "settings", path: "/trips/settings", fixture: "settings", owner: "P2-F" },
];
