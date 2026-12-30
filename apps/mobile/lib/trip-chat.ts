/** What to ask about a trip. The same two as apps/web/src/components/trip/trip-chat.tsx. */
export const TRIP_QUESTIONS = ['Should I book now?', 'What changed this week?'] as const;

/** The question a link asks for; only the page's own questions, so a link can't put words in the chat. */
export function tripQuestion(raw: string | undefined): string | undefined {
  return TRIP_QUESTIONS.find((question) => question === raw);
}

/** Tools that change what the trip page shows. */
const CHANGES_TRIP: ReadonlySet<string> = new Set(['pause_trip', 'resume_trip', 'set_notification']);

export function changesTrip(toolCalls: readonly string[]): boolean {
  return toolCalls.some((name) => CHANGES_TRIP.has(name));
}
