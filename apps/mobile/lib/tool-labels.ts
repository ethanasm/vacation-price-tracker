/**
 * What the chat says while the assistant uses a tool, in place of the tool's own name.
 * The twin of apps/web/src/lib/tool-labels.ts: keep the two in step.
 */
const LABELS: ReadonlyMap<string, string> = new Map([
  ['create_trip', 'Setting up a trip'],
  ['list_trips', 'Looking at your trips'],
  ['get_trip_details', 'Looking at trip details'],
  ['set_notification', 'Setting a price alert'],
  ['pause_trip', 'Pausing a trip'],
  ['resume_trip', 'Resuming a trip'],
  ['delete_trip', 'Deleting a trip'],
  ['refresh_trip_prices', 'Checking prices'],
  ['refresh_all_trip_prices', 'Checking prices'],
  ['search_flights', 'Searching flights'],
  ['search_hotels', 'Searching hotels'],
]);

/** A tool with no words of its own never shows its raw name. */
export function toolLabel(name: string | undefined): string {
  return LABELS.get(name ?? '') ?? 'Working on it';
}
