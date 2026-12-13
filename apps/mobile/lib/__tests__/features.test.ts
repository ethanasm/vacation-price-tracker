import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FEATURES_KEY, featuresFromResponse } from '../features';

test('featuresFromResponse is off until the server answers', () => {
  assert.deepEqual(featuresFromResponse(undefined), { multiCityTrips: false });
});

test('featuresFromResponse reads multi_city_trips', () => {
  assert.deepEqual(featuresFromResponse({ multi_city_trips: true }), { multiCityTrips: true });
  assert.deepEqual(featuresFromResponse({ multi_city_trips: false }), { multiCityTrips: false });
});

test('features live under one query key', () => {
  assert.deepEqual(FEATURES_KEY, ['features']);
});
