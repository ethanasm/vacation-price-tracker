import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FEATURES_KEY, featuresFromResponse } from '../features';

test('featuresFromResponse is off until the server answers', () => {
  assert.deepEqual(featuresFromResponse(undefined), { multiCityTrips: false, tripDetailV2: false, cancellationReminders: false, compareWeeks: false, journeysV2: false });
});

test('featuresFromResponse reads multi_city_trips', () => {
  assert.deepEqual(featuresFromResponse({ multi_city_trips: true }), { multiCityTrips: true, tripDetailV2: false, cancellationReminders: false, compareWeeks: false, journeysV2: false });
  assert.deepEqual(featuresFromResponse({ multi_city_trips: false }), { multiCityTrips: false, tripDetailV2: false, cancellationReminders: false, compareWeeks: false, journeysV2: false });
});

test('features live under one query key', () => {
  assert.deepEqual(FEATURES_KEY, ['features']);
});

test('featuresFromResponse reads trip_detail_v2', () => {
  assert.equal(featuresFromResponse({ multi_city_trips: true, trip_detail_v2: true }).tripDetailV2, true);
});

test('featuresFromResponse reads hotel_cancellation_reminders', () => {
  const data = { multi_city_trips: true, hotel_cancellation_reminders: true };
  assert.equal(featuresFromResponse(data).cancellationReminders, true);
});

test('featuresFromResponse reads compare_weeks', () => {
  assert.equal(featuresFromResponse({ multi_city_trips: true, compare_weeks: true }).compareWeeks, true);
});

test('featuresFromResponse reads journeys_v2', () => {
  assert.equal(featuresFromResponse({ multi_city_trips: true, journeys_v2: true }).journeysV2, true);
});
