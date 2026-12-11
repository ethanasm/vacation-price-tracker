import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ExcludedOffer } from '../api/client';
import { ApiError, NetworkError } from '../api/errors';
import { OFFER_REMOVED_MESSAGE, isRestoreGone, removedNoticePlacement, removedOfferGroups } from '../removed-offers';

const offer = (id: string, kind: 'flight' | 'hotel'): ExcludedOffer => ({
  id,
  kind,
  offer_key: `${kind}-key-${id}`,
  label: `${kind} ${id}`,
  created_at: '2026-12-10T12:00:00Z',
});

describe('removedOfferGroups', () => {
  it('is empty when nothing is removed', () => {
    assert.deepEqual(removedOfferGroups([]), []);
  });

  it('groups flights before hotels, keeping the newest-first order inside each', () => {
    const groups = removedOfferGroups([offer('h2', 'hotel'), offer('f2', 'flight'), offer('h1', 'hotel'), offer('f1', 'flight')]);
    assert.deepEqual(
      groups.map((g) => [g.kind, g.title, g.offers.map((o) => o.id)]),
      [
        ['flight', 'Flights', ['f2', 'f1']],
        ['hotel', 'Hotels', ['h2', 'h1']],
      ],
    );
  });

  it('leaves out a kind with nothing removed', () => {
    const groups = removedOfferGroups([offer('h1', 'hotel')]);
    assert.deepEqual(
      groups.map((g) => g.kind),
      ['hotel'],
    );
  });

  it('hides offers that were just restored', () => {
    const groups = removedOfferGroups([offer('f1', 'flight'), offer('h1', 'hotel')], new Set(['h1']));
    assert.deepEqual(
      groups.map((g) => [g.kind, g.offers.map((o) => o.id)]),
      [['flight', ['f1']]],
    );
    assert.deepEqual(removedOfferGroups([offer('f1', 'flight')], new Set(['f1'])), []);
  });
});

describe('isRestoreGone', () => {
  it('is true only for an API 404', () => {
    assert.equal(isRestoreGone(new ApiError(404, 'Not Found', 'Removed offer not found')), true);
    assert.equal(isRestoreGone(new ApiError(500, 'Server Error')), false);
    assert.equal(isRestoreGone(new ApiError(403, 'Forbidden')), false);
    assert.equal(isRestoreGone(new NetworkError()), false);
    assert.equal(isRestoreGone(new Error('boom')), false);
    assert.equal(isRestoreGone(undefined), false);
  });
});

describe('OFFER_REMOVED_MESSAGE', () => {
  it('matches the web confirmation copy', () => {
    assert.equal(OFFER_REMOVED_MESSAGE, 'Removed from tracking. Restore it from trip settings.');
  });
});

describe('removedNoticePlacement', () => {
  it('is null with nothing to confirm', () => {
    assert.equal(removedNoticePlacement(null, { flights: 3, hotels: 2 }), null);
  });

  it('goes under the list the offer was removed from', () => {
    assert.equal(removedNoticePlacement('flight', { flights: 3, hotels: 0 }), 'flight');
    assert.equal(removedNoticePlacement('hotel', { flights: 0, hotels: 2 }), 'hotel');
  });

  it('goes after the sections once that list is empty', () => {
    assert.equal(removedNoticePlacement('flight', { flights: 0, hotels: 2 }), 'end');
    assert.equal(removedNoticePlacement('hotel', { flights: 3, hotels: 0 }), 'end');
  });
});
