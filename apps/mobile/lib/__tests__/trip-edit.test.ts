import { describe, it, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTripUpdate,
  formLegsFromTrip,
  legPickNotes,
  pickNoteFields,
  savedAutoName,
  savedCustomStay,
  seedAlert,
  editedRooms,
  tripTypeForTrip,
  type TripEditForm,
} from '../trip-edit';
import type { components } from '../api/types';

type TripDetail = components['schemas']['TripDetail'];

/** A trip whose prefs exercise every field the mobile form does NOT expose. */
function makeTrip(overrides: Partial<TripDetail> = {}): TripDetail {
  return {
    id: 't1',
    name: 'Maui Getaway',
    origin_airport: 'SFO',
    destination_code: 'OGG',
    depart_date: '2026-09-10',
    return_date: '2026-09-17',
    status: 'active',
    track_flights: true,
    track_hotels: true,
    is_round_trip: true,
    flights_paused: false,
    adults: 2,
    flight_prefs: {
      airlines: ['UA', 'AS'],
      stops_mode: '1-stop',
      max_stops: 1,
      cabin: 'economy', include_basic_fares: false, include_agency_fares: false
    },
    hotel_prefs: {
      rooms: 2,
      adults_per_room: 3,
      city: 'Maui',
      room_selection_mode: 'preferred',
      preferred_room_types: ['Suite'],
      preferred_views: ['Ocean'],
      min_star_rating: 4,
    },
    notification_prefs: {
      threshold_type: 'flight_total',
      threshold_value: '1500.00',
      notify_without_threshold: false,
      email_enabled: false,
    },
    created_at: '2026-07-01T00:00:00Z',
    updated_at: '2026-07-01T00:00:00Z',
    ...overrides,
  };
}

/** Form state exactly as the edit screen seeds it from makeTrip(). */
function seededForm(overrides: Partial<TripEditForm> = {}): TripEditForm {
  return {
    name: 'Maui Getaway',
    origin: 'SFO',
    destination: 'OGG',
    departDate: '2026-09-10',
    isRoundTrip: true,
    tripType: 'round_trip',
    returnDate: '2026-09-17',
    legs: [],
    adults: '2',
    flightEnabled: true,
    cabin: 'economy',
    stopsMode: '1-stop',
    airlines: ['UA', 'AS'],
    includeBasicFares: false,
    includeAgencyFares: false,
    hotelEnabled: true,
    hotelCity: 'Maui',
    rooms: null,
    minStarRating: '4',
    roomTypes: ['Suite'],
    views: ['Ocean'],
    alert: { enabled: false, type: 'flight_total', price: '1500' },
    ...overrides,
  };
}

test('a rename-only edit keeps every saved filter', () => {
  const body = buildTripUpdate(makeTrip(), seededForm({ name: 'Maui (Sept)' }));
  assert.equal(body.name, 'Maui (Sept)');
  assert.deepEqual(body.flight_prefs, {
    airlines: ['UA', 'AS'],
    stops_mode: '1-stop', // saved 1-stop NOT collapsed to 'any'
    max_stops: 1,
    cabin: 'economy', include_basic_fares: false, include_agency_fares: false
  });
  assert.deepEqual(body.hotel_prefs, {
    rooms: 2,
    adults_per_room: 3,
    city: 'Maui',
    room_selection_mode: 'preferred',
    preferred_room_types: ['Suite'],
    preferred_views: ['Ocean'],
    min_star_rating: 4,
    check_in: null,
    check_out: null,
  });
  assert.deepEqual(body.notification_prefs, {
    threshold_type: 'flight_total',
    threshold_value: 1500,
    notify_without_threshold: false,
    email_enabled: false,
  });
});

test('the filters picked on the form are the ones saved', () => {
  const body = buildTripUpdate(
    makeTrip(),
    seededForm({
      stopsMode: 'nonstop',
      airlines: ['DL'],
      rooms: { rooms: 1, adultsPerRoom: 2 },
      minStarRating: 'any',
      roomTypes: [],
      views: ['City'],
    }),
  );
  assert.equal(body.flight_prefs?.stops_mode, 'nonstop');
  assert.deepEqual(body.flight_prefs?.airlines, ['DL']);
  assert.equal(body.hotel_prefs?.rooms, 1);
  assert.equal(body.hotel_prefs?.adults_per_room, 2);
  assert.equal(body.hotel_prefs?.min_star_rating, null);
  assert.deepEqual(body.hotel_prefs?.preferred_room_types, []);
  assert.deepEqual(body.hotel_prefs?.preferred_views, ['City']);
});

test('disabled sections omit their prefs object so saved prefs survive a re-enable', () => {
  const body = buildTripUpdate(makeTrip(), seededForm({ flightEnabled: false, hotelEnabled: false }));
  assert.equal(body.track_flights, false);
  assert.equal(body.track_hotels, false);
  assert.ok(!('flight_prefs' in body));
  assert.ok(!('hotel_prefs' in body));
});

test('a trip without saved prefs gets the create-form defaults', () => {
  const bare = makeTrip({ flight_prefs: null, hotel_prefs: null, notification_prefs: null });
  const body = buildTripUpdate(bare, seededForm({ stopsMode: 'any', airlines: [], minStarRating: 'any', roomTypes: [], views: [], alert: { enabled: true, type: 'trip_total', price: '' } }));
  assert.deepEqual(body.flight_prefs, { airlines: [], stops_mode: 'any', max_stops: null, cabin: 'economy', include_basic_fares: false, include_agency_fares: false });
  assert.deepEqual(body.hotel_prefs, {
    rooms: 1,
    adults_per_room: 2,
    city: 'Maui',
    room_selection_mode: 'cheapest',
    preferred_room_types: [],
    preferred_views: [],
    min_star_rating: null,
    check_in: null,
    check_out: null,
  });
  assert.deepEqual(body.notification_prefs, {
    threshold_type: 'trip_total',
    threshold_value: 0,
    notify_without_threshold: true,
    email_enabled: true,
  });
});

test('a blank price alerts on any drop; a typed one is saved, also while the alert is off', () => {
  const trip = makeTrip();
  const blank = buildTripUpdate(trip, seededForm({ alert: { enabled: true, type: 'hotel_total', price: '' } }));
  assert.equal(blank.notification_prefs?.threshold_type, 'hotel_total');
  assert.equal(blank.notification_prefs?.notify_without_threshold, true);
  assert.equal(blank.notification_prefs?.threshold_value, 0);
  const set = buildTripUpdate(trip, seededForm({ alert: { enabled: false, type: 'trip_total', price: '800' } }));
  assert.equal(set.notification_prefs?.email_enabled, false);
  assert.equal(set.notification_prefs?.notify_without_threshold, false);
  assert.equal(set.notification_prefs?.threshold_value, 800);
});

test('normalization: trims + uppercases codes, clamps adults to 1–9, blank return goes one-way', () => {
  const body = buildTripUpdate(
    makeTrip(),
    seededForm({ origin: ' sfo ', destination: 'ogg', adults: '99', returnDate: '' }),
  );
  assert.equal(body.origin_airport, 'SFO');
  assert.equal(body.destination_code, 'OGG');
  assert.equal(body.adults, 9);
  assert.equal(body.is_round_trip, false);
  assert.equal(body.return_date, null);
  assert.equal(buildTripUpdate(makeTrip(), seededForm({ adults: '' })).adults, 1);
  assert.equal(buildTripUpdate(makeTrip(), seededForm({ adults: '0' })).adults, 1);
});

test('the round-trip toggle wins over a lingering return date', () => {
  const body = buildTripUpdate(
    makeTrip(),
    seededForm({ isRoundTrip: false, tripType: 'one_way', returnDate: '2026-09-17' }),
  );
  assert.equal(body.is_round_trip, false);
  assert.equal(body.return_date, null);
});

test('seedAlert: a blank price for any drop or no saved alert, the number otherwise', () => {
  assert.deepEqual(seedAlert(makeTrip()), { enabled: false, type: 'flight_total', price: '1500' });
  assert.deepEqual(seedAlert(makeTrip({ notification_prefs: null })), { enabled: true, type: 'trip_total', price: '' });
  const notifyAlways = makeTrip({
    notification_prefs: {
      threshold_type: 'trip_total',
      threshold_value: '0.00',
      notify_without_threshold: true,
      email_enabled: true,
    },
  });
  assert.deepEqual(seedAlert(notifyAlways), { enabled: true, type: 'trip_total', price: '' });
});

test('hotel rooms follow the travelers until someone chose them', () => {
  const withRooms = (adults: number, rooms: number, perRoom: number) => {
    const trip = makeTrip({ adults });
    return { ...trip, hotel_prefs: { ...trip.hotel_prefs!, rooms, adults_per_room: perRoom } };
  };
  // As the form would set them for 2, so they follow to 5.
  assert.deepEqual(editedRooms(withRooms(2, 1, 2), 5), { rooms: 2, adultsPerRoom: 3 });
  // Chosen on web, and still big enough.
  assert.deepEqual(editedRooms(withRooms(2, 2, 2), 3), { rooms: 2, adultsPerRoom: 2 });
  // Chosen, but no longer big enough.
  assert.deepEqual(editedRooms(withRooms(2, 2, 1), 4), { rooms: 1, adultsPerRoom: 4 });
  // The number of travelers didn't change: neither do the rooms.
  assert.deepEqual(editedRooms(withRooms(4, 1, 2), 4), { rooms: 1, adultsPerRoom: 2 });
  assert.deepEqual(editedRooms(makeTrip({ hotel_prefs: null }), 3), { rooms: 1, adultsPerRoom: 3 });
  assert.equal(buildTripUpdate(withRooms(2, 1, 2), seededForm({ adults: '4' })).hotel_prefs?.adults_per_room, 4);
});

describe('pickNoteFields', () => {
  const saved = { origin: 'SFO', destination: 'NRT', departDate: '2027-05-04', returnDate: '2027-05-18' };
  const legs = (out: string | null, back: string | null) =>
    ({ legs: [{ picked_key: out }, { picked_key: back }] }) as unknown as TripDetail;

  it('warns under nothing when no leg is picked', () => {
    const edited = { origin: 'OAK', destination: 'HND', departDate: '2027-05-05', returnDate: '2027-05-19' };
    assert.deepEqual(pickNoteFields(legs(null, null), saved, edited), []);
  });

  it('warns under a changed airport when either leg is picked', () => {
    assert.deepEqual(pickNoteFields(legs(null, 'k'), saved, { ...saved, origin: 'OAK' }), ['origin']);
    assert.deepEqual(pickNoteFields(legs('k', null), saved, { ...saved, destination: 'HND' }), ['destination']);
  });

  it('warns under a changed date only when that flight is picked', () => {
    const edited = { ...saved, departDate: '2027-05-05', returnDate: '2027-05-19' };
    assert.deepEqual(pickNoteFields(legs('k', null), saved, edited), ['departDate']);
    assert.deepEqual(pickNoteFields(legs(null, 'k'), saved, edited), ['returnDate']);
  });

  it('a trip without legs never warns', () => {
    assert.deepEqual(pickNoteFields({} as TripDetail, saved, { ...saved, origin: 'OAK' }), []);
  });
});

const tripLeg = (position: number, origin: string, destination: string, depart_date: string, picked_key: string | null = null) => ({
  id: `leg-${position}`,
  position,
  origin,
  destination,
  depart_date,
  ticket_id: 't-0',
  picked_key,
  picked_label: null,
  board: null,
});

describe('legs on edit', () => {
  const multiCityTrip = makeTrip({
    origin_airport: 'SFO',
    destination_code: 'NRT',
    depart_date: '2027-05-04',
    return_date: '2027-05-18',
    legs: [
      tripLeg(0, 'SFO', 'NRT', '2027-05-04', 'k0'),
      tripLeg(1, 'NRT', 'KIX', '2027-05-10'),
      tripLeg(2, 'KIX', 'SFO', '2027-05-18'),
    ],
  });
  const savedRows = [
    { origin: 'SFO', destination: 'NRT', date: '2027-05-04' },
    { origin: 'NRT', destination: 'KIX', date: '2027-05-10' },
    { origin: 'KIX', destination: 'SFO', date: '2027-05-18' },
  ];
  const multiForm = (legs = savedRows) =>
    seededForm({ tripType: 'multi_city', isRoundTrip: false, legs, hotelCheckIn: '2027-05-05', hotelCheckOut: '2027-05-18' });

  it('opens a trip as Multi-city only when its legs are not a plain round trip or one-way', () => {
    assert.equal(tripTypeForTrip(multiCityTrip), 'multi_city');
    assert.equal(
      tripTypeForTrip(makeTrip({ legs: [tripLeg(0, 'SFO', 'OGG', '2026-09-10'), tripLeg(1, 'OGG', 'SFO', '2026-09-17')] })),
      'round_trip',
    );
    assert.equal(tripTypeForTrip(makeTrip({ legs: [tripLeg(0, 'SFO', 'OGG', '2026-09-10')] })), 'one_way');
    assert.equal(tripTypeForTrip(makeTrip({ legs: [] })), 'round_trip');
    assert.equal(tripTypeForTrip(makeTrip({ legs: undefined, is_round_trip: false })), 'one_way');
  });

  it('seeds the flight rows from the legs in order', () => {
    assert.deepEqual(formLegsFromTrip(multiCityTrip), savedRows);
    assert.deepEqual(formLegsFromTrip(makeTrip({ legs: [] })), []);
  });

  it('sends changed Multi-city legs, the route they describe, and the hotel stay', () => {
    const edited = savedRows.map((row, i) => (i === 1 ? { ...row, destination: 'kix ', date: '2027-05-11' } : row));
    const body = buildTripUpdate(multiCityTrip, multiForm(edited));
    assert.deepEqual(body.legs, [
      { origin: 'SFO', destination: 'NRT', depart_date: '2027-05-04' },
      { origin: 'NRT', destination: 'KIX', depart_date: '2027-05-11' },
      { origin: 'KIX', destination: 'SFO', depart_date: '2027-05-18' },
    ]);
    assert.equal(body.origin_airport, 'SFO');
    assert.equal(body.destination_code, 'NRT');
    assert.equal(body.depart_date, '2027-05-04');
    assert.equal(body.return_date, '2027-05-18');
    assert.equal(body.is_round_trip, true);
    assert.equal(body.hotel_prefs?.check_in, '2027-05-05');
    assert.equal(body.hotel_prefs?.check_out, '2027-05-18');
  });

  it('leaves unchanged Multi-city legs and the route out, so a rename works with the flag off', () => {
    const body = buildTripUpdate(multiCityTrip, multiForm());
    assert.ok(!('legs' in body));
    assert.ok(!('origin_airport' in body));
    assert.ok(!('depart_date' in body));
    assert.ok(!('return_date' in body));
    assert.ok(!('is_round_trip' in body));
  });

  it('leaves the dates out when the flights are unchanged, so a trip that has left can be renamed', () => {
    const left = makeTrip({ legs: [tripLeg(0, 'SFO', 'OGG', '2026-09-10'), tripLeg(1, 'OGG', 'SFO', '2026-09-17')] });
    const body = buildTripUpdate(left, seededForm({ name: 'Maui, done' }));
    assert.equal(body.name, 'Maui, done');
    for (const field of ['legs', 'origin_airport', 'depart_date', 'return_date']) assert.ok(!(field in body), field);
    assert.equal(buildTripUpdate(left, seededForm({ returnDate: '2026-09-18' })).legs?.length, 2);
  });

  it('sends two reversed legs for a round trip and one for a one-way', () => {
    const round = buildTripUpdate(multiCityTrip, seededForm({ origin: 'SFO', destination: 'NRT', departDate: '2027-05-04', returnDate: '2027-05-18' }));
    assert.deepEqual(round.legs, [
      { origin: 'SFO', destination: 'NRT', depart_date: '2027-05-04' },
      { origin: 'NRT', destination: 'SFO', depart_date: '2027-05-18' },
    ]);
    const oneWay = buildTripUpdate(
      multiCityTrip,
      seededForm({
        tripType: 'one_way',
        isRoundTrip: false,
        origin: 'SFO',
        destination: 'NRT',
        departDate: '2027-05-04',
        hotelCheckIn: '2027-05-04',
        hotelCheckOut: '2027-05-07',
      }),
    );
    assert.deepEqual(oneWay.legs, [{ origin: 'SFO', destination: 'NRT', depart_date: '2027-05-04' }]);
    assert.equal(oneWay.return_date, null);
    assert.equal(oneWay.hotel_prefs?.check_in, '2027-05-04');
    assert.equal(oneWay.hotel_prefs?.check_out, '2027-05-07');
  });

  it('notes a changed row only when its flight has a pick', () => {
    const edited = savedRows.map((row) => ({ ...row, date: '2027-05-19' }));
    assert.deepEqual(legPickNotes(multiCityTrip, savedRows), [false, false, false]);
    assert.deepEqual(legPickNotes(multiCityTrip, edited), [true, false, false]);
    // A row added past the saved legs has no pick to clear.
    assert.deepEqual(legPickNotes(multiCityTrip, [...savedRows, savedRows[0]]), [false, false, false, false]);
  });
});

describe('a saved trip whose dates move', () => {
  const oneWay = (check_in: string | null, check_out: string | null, legs = true) =>
    makeTrip({
      name: 'San Diego · Jun 1',
      origin_airport: 'SFO',
      destination_code: 'SAN',
      depart_date: '2027-06-01',
      return_date: null,
      is_round_trip: false,
      legs: legs ? [tripLeg(0, 'SFO', 'SAN', '2027-06-01')] : [],
      hotel_prefs: { ...makeTrip({}).hotel_prefs!, check_in, check_out },
    });

  it('keeps one-way hotel dates only when they were moved off the flight', () => {
    // The dates every one-way trip is created with follow the flight.
    assert.equal(savedCustomStay(oneWay('2027-06-01', '2027-06-02')), null);
    assert.equal(savedCustomStay(oneWay('2027-06-01', '2027-06-02', false)), null);
    assert.equal(savedCustomStay(oneWay(null, null)), null);
    assert.deepEqual(savedCustomStay(oneWay('2027-06-01', '2027-06-04')), { checkIn: '2027-06-01', checkOut: '2027-06-04' });
  });

  it('sends the one-way hotel dates on save', () => {
    const body = buildTripUpdate(
      oneWay(null, null),
      seededForm({
        tripType: 'one_way', isRoundTrip: false, departDate: '2027-06-10', returnDate: '',
        hotelCheckIn: '2027-06-10', hotelCheckOut: '2027-06-11',
      }),
    );
    assert.equal(body.hotel_prefs?.check_in, '2027-06-10');
    assert.equal(body.hotel_prefs?.check_out, '2027-06-11');
  });

  it('knows a suggested name from a typed one', () => {
    const roundTrip = { origin_airport: 'SFO', destination_code: 'SAN', depart_date: '2027-05-10', return_date: '2027-05-14', is_round_trip: true, legs: [] };
    assert.equal(savedAutoName(oneWay(null, null)), 'San Diego · Jun 1');
    assert.equal(savedAutoName(makeTrip({ ...roundTrip, name: 'San Diego · May 10–14' })), 'San Diego · May 10–14');
    assert.equal(savedAutoName(makeTrip({ ...roundTrip, name: 'Beach week' })), '');
    assert.equal(savedAutoName(makeTrip({ ...roundTrip, destination_code: 'QQQ', name: 'QQQ · May 10–14' })), '');
    const legs = [tripLeg(0, 'SFO', 'SAN', '2027-05-10'), tripLeg(1, 'SAN', 'LAX', '2027-05-12'), tripLeg(2, 'LAX', 'SFO', '2027-05-18')];
    assert.equal(savedAutoName(makeTrip({ ...roundTrip, legs, name: 'San Diego · May 10–18' })), 'San Diego · May 10–18');
  });
});
