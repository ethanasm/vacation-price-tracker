import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { TripCreate } from '../api/client';
import { chatTripFormSeed, defaultTripFormSeed, getChatTripForm, refilledForm, setChatTripForm } from '../chat-trip-form';

const TODAY = '2027-05-01';

test('the plain form starts without dates', () => {
  assert.deepEqual(defaultTripFormSeed(), {
    name: '',
    origin: '',
    destination: '',
    departDate: '',
    returnDate: '',
    adults: '1',
    roundTrip: true,
    cabin: 'economy',
    stopsMode: 'any',
    airlines: [],
    includeBasicFares: false,
    includeAgencyFares: false,
    hotelCity: '',
    hotelStay: null,
    rooms: null,
    minStarRating: 'any',
    roomTypes: [],
    views: [],
  });
  assert.deepEqual(chatTripFormSeed({}, TODAY), defaultTripFormSeed());
});

test('keeps everything the user already told the assistant', () => {
  assert.deepEqual(
    chatTripFormSeed(
      {
        name: ' Hawaii ',
        origin_airport: 'sfo',
        destination_code: 'HNL',
        depart_date: '2027-06-10',
        return_date: '2027-06-14',
        adults: 2,
        is_round_trip: false,
        cabin: 'business',
        stops_mode: 'nonstop',
        include_basic_fares: true,
        hotel_city: 'Honolulu',
        airlines: ['ua', 'United', 7, 'UA'],
        hotel_rooms: 1,
        min_star_rating: 4,
        room_types: ['King'],
        views: ['Ocean'],
      },
      TODAY,
    ),
    { name: 'Hawaii', origin: 'SFO', destination: 'HNL', departDate: '2027-06-10', returnDate: '2027-06-14', adults: '2', roundTrip: false, cabin: 'business', stopsMode: 'nonstop', airlines: ['UA'], includeBasicFares: true, includeAgencyFares: false, hotelCity: 'Honolulu', rooms: { rooms: 1, adultsPerRoom: 2 }, minStarRating: '4', roomTypes: ['King'], views: ['Ocean'] },
  );
});

test('a departure alone puts the return a week after it', () => {
  assert.equal(chatTripFormSeed({ depart_date: '2027-06-10' }, TODAY).returnDate, '2027-06-17');
  // 2028-04-24 is the last bookable day, so there is no room for a return.
  const last = chatTripFormSeed({ depart_date: '2028-04-24' }, TODAY);
  assert.deepEqual([last.departDate, last.returnDate], ['2028-04-24', '']);
});

test('drops values the form could not hold', () => {
  const seed = chatTripFormSeed(
    {
      name: 42,
      origin_airport: 'San Francisco',
      destination_code: null,
      depart_date: '2027-02-30',
      return_date: '2020-01-01',
      adults: 12,
      cabin: 'steerage',
      stops_mode: 'any',
      hotel_city: null,
    },
    TODAY,
  );
  assert.deepEqual(seed, defaultTripFormSeed());
  assert.equal(chatTripFormSeed({ name: 'x'.repeat(150) }, TODAY).name.length, 100);
  assert.equal(chatTripFormSeed({ depart_date: '2027-04-30' }, TODAY).departDate, '');
  // A return alone is still a date the user gave.
  assert.equal(chatTripFormSeed({ return_date: '2027-06-14' }, TODAY).returnDate, '2027-06-14');
});

test('hands the chat form to the modal', () => {
  assert.equal(getChatTripForm(), null);
  const form = { prefilled: { name: 'Hawaii' }, submit: async () => undefined };
  setChatTripForm(form);
  assert.equal(getChatTripForm(), form);
});

test('a refused trip refills its form with what the user sent', () => {
  const request = { toolCallId: 'c1', toolName: 'create_trip', component: 'create-trip-form', prefilled: { name: 'old' } };
  const again = refilledForm(request, {
    name: 'Hawaii',
    origin_airport: 'SFO',
    destination_code: 'HNL',
    depart_date: '2027-06-10',
    return_date: null,
    is_round_trip: false,
    adults: 2,
    track_flights: true,
    track_hotels: true,
    flight_prefs: { cabin: 'first', stops_mode: 'nonstop', airlines: ['DL'], include_agency_fares: true },
    hotel_prefs: { check_in: '2027-06-10', check_out: '2027-06-13', city: 'Waikiki', rooms: 2, adults_per_room: 1, min_star_rating: 3, preferred_room_types: ['Suite'] },
    notification_prefs: { threshold_value: 0 },
  } as TripCreate);
  assert.equal(again.toolCallId, 'c1');
  assert.deepEqual(chatTripFormSeed(again.prefilled, TODAY), {
    name: 'Hawaii',
    origin: 'SFO',
    destination: 'HNL',
    departDate: '2027-06-10',
    returnDate: '2027-06-17',
    adults: '2',
    roundTrip: false,
    cabin: 'first',
    stopsMode: 'nonstop',
    airlines: ['DL'],
    includeBasicFares: false,
    includeAgencyFares: true,
    hotelCity: 'Waikiki',
    hotelStay: null,
    hotelStay: { checkIn: '2027-06-10', checkOut: '2027-06-13' },
    rooms: { rooms: 2, adultsPerRoom: 1 },
    minStarRating: '3',
    roomTypes: ['Suite'],
    views: [],
  });
});

test('hotel dates come back only when they were moved off the flight', () => {
  const stay = (hotel_check_in: unknown, hotel_check_out: unknown) =>
    chatTripFormSeed({ depart_date: '2027-06-10', is_round_trip: false, hotel_check_in, hotel_check_out }, TODAY).hotelStay;
  assert.equal(stay('2027-06-10', '2027-06-11'), null);
  assert.deepEqual(stay('2027-06-10', '2027-06-12'), { checkIn: '2027-06-10', checkOut: '2027-06-12' });
  assert.equal(stay('2027-06-12', '2027-06-10'), null);
  assert.equal(stay(undefined, '2027-06-12'), null);
});

test('rooms: half an answer is completed from the travelers, and none leaves them to the form', () => {
  assert.deepEqual(chatTripFormSeed({ adults: 4, adults_per_room: 2 }, TODAY).rooms, { rooms: 2, adultsPerRoom: 2 });
  assert.deepEqual(chatTripFormSeed({ adults: 9, hotel_rooms: 3 }, TODAY).rooms, { rooms: 3, adultsPerRoom: 3 });
  assert.equal(chatTripFormSeed({ adults: 4, hotel_rooms: 0 }, TODAY).rooms, null);
});
