/**
 * A trip being reviewed, read from its detail: what it costs, what was chosen,
 * and which choices are gone. Pure. The mobile app keeps a copy
 * (apps/mobile/lib/review.ts); keep the two in step.
 */
import type { ApiHotelOffer as HotelOffer, PriceSnapshot, TripDetail } from "@/lib/api";
import { getAirlineName as airlineName } from "./format";
import {
  hasHotelStay,
  hotelCheckNote,
  missingHotelNote,
  trackedHotel,
} from "./hotel-pick";
import { isPricing } from "./leg-board";
import { type LostPick, lostPicks } from "./new-trip";
import { trackedSides, tripOffers } from "./offer-snapshot";
import { parsePrice } from "./price-history";
import { legView } from "./trip-board";

export interface Detail {
  trip: TripDetail;
  price_history: PriceSnapshot[];
}

export interface Review {
  flies: boolean;
  stays: boolean;
  flight: number | null;
  hotel: number | null;
  /** Null while a side has no price: one side alone is not the trip's price. */
  total: number | null;
  hotels: HotelOffer[];
  /** The picked hotel, or the cheapest without a pick. Null when the pick isn't listed. */
  chosen: HotelOffer | null;
  nights: number;
  stay: { from: string; to: string } | null;
  /** A new flight pick or hotel change is being priced. */
  checking: boolean;
  hotelChecking: boolean;
  lost: LostPick[];
  /** The day the first flight lands, when the hotel starts before it: a night nobody sleeps in. */
  landsAfterCheckIn: string | null;
  /** Why there is no total, in words, or null. */
  why: string | null;
}

export function readReview({ trip, price_history }: Detail): Review {
  const { trackFlights: flies, trackHotels: stays } = trackedSides(trip);
  const { hotels } = tripOffers(price_history, trip);
  const pick = trip.picked_hotel ?? null;
  const chosen = stays ? trackedHotel(hotels, pick) : null;
  const hotelChecking = stays && trip.hotel_check === "checking";
  const note = stays
    ? (hotelCheckNote(trip.hotel_check) ?? missingHotelNote(hotels, pick))
    : null;
  const tickets = flies ? (trip.tickets ?? []) : [];
  const flight = flies ? parsePrice(trip.current_flight_price) : null;
  let hotel = stays ? parsePrice(trip.current_hotel_price) : null;
  if (chosen) hotel = parsePrice(chosen.price);
  else if (note) hotel = null;
  const short =
    (flies && flight === null) ||
    (stays && hasHotelStay(trip) && (hotel === null || note !== null));
  const pricing = isPricing(tickets);

  const from = trip.hotel_prefs?.check_in ?? trip.depart_date;
  const to = trip.hotel_prefs?.check_in
    ? trip.hotel_prefs.check_out
    : trip.return_date;
  const stay = stays && to ? { from, to } : null;
  const nights = stay
    ? Math.max(
        0,
        Math.round(
          (Date.parse(`${stay.to}T12:00:00Z`) -
            Date.parse(`${stay.from}T12:00:00Z`)) /
            86_400_000,
        ),
      )
    : 0;

  const rows = flies
    ? (trip.legs ?? []).map((leg) => ({
        legId: leg.id,
        view: legView(
          leg,
          tickets.find(({ id }) => id === leg.ticket_id),
          airlineName,
        ),
      }))
    : [];
  const lost = lostPicks(rows, {
    picked: pick?.name ?? null,
    listed: chosen !== null,
    checking: hotelChecking || price_history.length === 0,
  });
  const lands = rows[0]?.view.option?.arrival_time?.slice(0, 10) ?? "";
  const unused = stay !== null && lands > stay.from && lands < stay.to;
  let why: string | null = null;
  if (short) {
    if (pricing || hotelChecking) why = "Checking your choices…";
    else if (lost.length > 0) why = "Choose again for a total.";
    else if (tickets.some(({ status }) => status === "no_fare"))
      why = "No fare fits your settings on these dates.";
    else why = note ?? "No price for these dates yet.";
  }
  return {
    flies,
    stays,
    flight,
    hotel,
    total: short ? null : (flight ?? 0) + (hotel ?? 0),
    hotels,
    chosen,
    nights,
    stay,
    checking: pricing,
    hotelChecking,
    lost,
    landsAfterCheckIn: unused ? lands : null,
    why,
  };
}
