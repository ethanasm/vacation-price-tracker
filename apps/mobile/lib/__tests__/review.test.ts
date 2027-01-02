import { it } from 'node:test';
import assert from 'node:assert/strict';
import { type Detail, readReview } from '../review';

const at = '2027-01-02T00:00:00Z';
const hotel = (name: string, price: string) => ({ id: name, name, price, rating: 4, stable_key: `h2:${name}` });
const option = (label: string, lands: string) => ({
  key: label,
  label,
  price: '1820',
  price_kind: 'from',
  departure_time: '2027-09-18T09:15:00',
  arrival_time: `${lands}T16:50:00`,
  duration_minutes: 655,
  stops: 0,
  stop_airports: [],
  carriers: ['UA'],
  segments: [],
});
const detail = (trip: object = {}, history: object[] | null = null): Detail =>
  ({
    trip: {
      id: 'd1',
      depart_date: '2027-09-18',
      return_date: '2027-09-26',
      adults: 2,
      track_flights: true,
      track_hotels: true,
      current_flight_price: '1820',
      current_hotel_price: '1850',
      purchases: [],
      picked_hotel: null,
      hotel_prefs: { city: 'Munich', check_in: '2027-09-19', check_out: '2027-09-26' },
      tickets: [{ id: 'k1', position: 0, kind: 'one_way', leg_ids: ['l1'], price: '1820', status: 'ok', fare: null }],
      legs: [
        {
          id: 'l1',
          position: 0,
          origin: 'SFO',
          destination: 'MUC',
          depart_date: '2027-09-18',
          ticket_id: 'k1',
          picked_key: null,
          picked_label: null,
          board: { created_at: at, stale: false, assumes_label: null, options: [option('UA194', '2027-09-19')] },
        },
      ],
      ...trip,
    },
    price_history: history ?? [
      { id: 's1', created_at: at, flight_price: '1820', hotel_price: '1850', flight_offers: [], hotel_offers: [hotel('Hof', '1850'), hotel('Platzl', '1990')] },
    ],
  }) as never;

it('adds up the flights and the cheapest hotel', () => {
  const review = readReview(detail());
  assert.equal(review.total, 3670);
  assert.equal(review.chosen?.name, 'Hof');
  assert.equal(review.nights, 7);
  assert.equal(review.landsAfterCheckIn, null);
  assert.equal(review.why, null);
});

it('prices the picked hotel, and never another in its place', () => {
  const picked = readReview(detail({ picked_hotel: { key: 'h2:Platzl', name: 'Platzl' } }));
  assert.equal(picked.hotel, 1990);
  const gone = readReview(detail({ picked_hotel: { key: 'h2:Ritz', name: 'Ritz' } }));
  assert.equal(gone.total, null);
  assert.equal(gone.chosen, null);
  assert.equal(gone.lost[0]?.kind, 'hotel');
  assert.equal(gone.why, 'Choose again for a total.');
});

it('sees a night paid for before the flight lands', () => {
  const stay = { hotel_prefs: { city: 'Munich', check_in: null, check_out: null } };
  assert.equal(readReview(detail(stay)).landsAfterCheckIn, '2027-09-19');
});

it('says why there is no total', () => {
  const ticket = (status: string) => ({
    current_flight_price: null,
    tickets: [{ id: 'k1', position: 0, kind: 'one_way', leg_ids: ['l1'], price: null, status, fare: null }],
  });
  assert.equal(readReview(detail(ticket('pricing'))).why, 'Checking your choices…');
  assert.equal(readReview(detail(ticket('no_fare'))).why, 'No fare fits your settings on these dates.');
  assert.equal(readReview(detail({ hotel_check: 'checking' })).hotelChecking, true);
  const flightsOnly = readReview(detail({ track_hotels: false, hotel_prefs: null }));
  assert.equal(flightsOnly.total, 1820);
  assert.equal(flightsOnly.stay, null);
});
