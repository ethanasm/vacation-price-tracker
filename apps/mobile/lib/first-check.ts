/**
 * What a trip's page says before its first price. The twin of
 * apps/web/src/lib/first-check.ts: keep the two in step.
 */
import { routeChain } from './leg-board';

interface FirstCheckTrip {
  status: string;
  origin_airport: string;
  destination_code: string;
  legs?: { origin: string; destination: string }[] | null;
  hotel_prefs?: { city?: string | null } | null;
  notification_prefs?: {
    email_enabled?: boolean;
    notify_without_threshold?: boolean;
    threshold_value?: string | number | null;
  } | null;
}

export interface FirstCheckCopy {
  title: string;
  lines: string[];
  /** Offer to check again: nothing is running and the trip is still tracked. */
  canRetry: boolean;
}

/** "Prices are checked every day", with what the alert does once they are in. */
function dailyLine(prefs: FirstCheckTrip['notification_prefs']): string {
  if (!prefs || prefs.email_enabled === false) return 'After that, we check every day.';
  const target = Number(prefs.threshold_value);
  if (prefs.notify_without_threshold || !(target > 0)) {
    return 'After that, we check every day and tell you when the price drops.';
  }
  const price = `$${target.toLocaleString('en-US')}`;
  return `After that, we check every day and tell you when the price is ${price} or less.`;
}

/** The words for a trip with no price yet, while a check runs (`checking`) or after one found nothing. */
export function firstCheckCopy(trip: FirstCheckTrip, trackFlights: boolean, checking: boolean): FirstCheckCopy {
  if (checking) {
    const legs = trip.legs ?? [];
    const stops = legs.length > 2 ? routeChain(legs) : [trip.origin_airport, trip.destination_code];
    const what = trackFlights ? stops.join(' to ') : `hotels in ${trip.hotel_prefs?.city || trip.destination_code}`;
    return {
      title: `Finding prices for ${what}`,
      lines: ['This can take a few minutes. You can leave this page.', dailyLine(trip.notification_prefs)],
      canRetry: false,
    };
  }
  if (trip.status.toLowerCase() === 'paused') {
    return { title: 'No prices yet', lines: ['Tracking is paused. Turn it on to start checking.'], canRetry: false };
  }
  return {
    title: 'No prices yet',
    lines: ["The first check didn't find any. Try again, or edit the trip if the dates or airports are wrong."],
    canRetry: true,
  };
}
