require('./_setup-rn-mocks.cjs');

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const TestRenderer = require('react-test-renderer');

const { ThemeProvider } = require('../../lib/theme/index.tsx');
const { FlightRow } = require('../aurora/flight-row.tsx');
const { HotelRow } = require('../aurora/hotel-row.tsx');
const { RemovedOffersSection } = require('../aurora/removed-offers-section.tsx');
const { removedOfferGroups } = require('../../lib/removed-offers.ts');

function render(Component, props) {
  let r;
  TestRenderer.act(() => {
    r = TestRenderer.create(React.createElement(ThemeProvider, null, React.createElement(Component, props)));
  });
  return r;
}
const byTestId = (r, id) => r.root.findAll((n) => n.type === 'rn-pressable' && n.props.testID === id);
const texts = (r) =>
  r.root
    .findAllByType('rn-text')
    .map((n) => [].concat(n.props.children).join(''));

const FLIGHT = {
  id: 'f1',
  price: '420.00',
  airline_code: 'UA',
  airline_name: 'United',
  stable_key: 'f1:2026-08-22:UA670',
  itineraries: [
    {
      segments: [
        {
          carrier_code: 'UA',
          flight_number: 'UA670',
          departure_airport: 'SFO',
          arrival_airport: 'RDM',
          departure_time: '2026-08-22T08:00:00',
          arrival_time: '2026-08-22T09:30:00',
        },
      ],
    },
  ],
};
const HOTEL = { id: 'h1', name: 'The Grand', price: '900.00', rating: 4, stable_key: 'h1:the grand' };

function rowProps(offer, extra) {
  return { offer, nights: 3, selected: true, expanded: true, onPress: () => {}, ...extra };
}

describe('Remove from tracking in an offer row', () => {
  for (const [kind, Row, offer, name] of [
    ['flight', FlightRow, FLIGHT, 'United $420'],
    ['hotel', HotelRow, HOTEL, 'The Grand'],
  ]) {
    it(`shows on an expanded ${kind} row and reports the press`, () => {
      let pressed = 0;
      const r = render(Row, rowProps(offer, { onRemove: () => pressed++ }));
      const [button] = byTestId(r, `offer-remove-${kind}`);
      assert.ok(button, 'remove action rendered');
      assert.ok(texts(r).includes('Remove from tracking'));
      // Names the offer the way its row announces it.
      assert.equal(button.props.accessibilityLabel, `Remove ${name} from tracking`);
      TestRenderer.act(() => button.props.onPress());
      assert.equal(pressed, 1);
    });

    it(`is hidden on a collapsed ${kind} row`, () => {
      const r = render(Row, rowProps(offer, { expanded: false, onRemove: () => {} }));
      assert.equal(byTestId(r, `offer-remove-${kind}`).length, 0);
    });

    it(`is hidden when the ${kind} has no stable_key`, () => {
      const r = render(Row, rowProps({ ...offer, stable_key: null }, { onRemove: () => {} }));
      assert.equal(byTestId(r, `offer-remove-${kind}`).length, 0);
    });

    it(`is disabled while a removal is in flight (${kind})`, () => {
      const r = render(Row, rowProps(offer, { onRemove: () => {}, removing: true }));
      assert.equal(byTestId(r, `offer-remove-${kind}`)[0].props.disabled, true);
    });
  }
});

describe('RemovedOffersSection', () => {
  const offers = [
    { id: 'x2', kind: 'hotel', offer_key: 'h1:the grand', label: 'The Grand', created_at: '2026-12-10T12:00:00Z' },
    { id: 'x1', kind: 'flight', offer_key: 'f1:x', label: 'UA670 / UA702', created_at: '2026-12-09T12:00:00Z' },
  ];

  it('shows the empty state when nothing is removed', () => {
    const r = render(RemovedOffersSection, { groups: [], restoringId: null, onRestore: () => {} });
    assert.deepEqual(texts(r), [
      'Removed from tracking',
      'Nothing removed. Remove a flight or hotel from its row on the trip page.',
    ]);
  });

  it('lists Flights then Hotels with a Restore per row', () => {
    const restored = [];
    const r = render(RemovedOffersSection, {
      groups: removedOfferGroups(offers),
      restoringId: null,
      onRestore: (o) => restored.push(o.id),
    });
    assert.deepEqual(texts(r), [
      'Removed from tracking',
      'Flights',
      'UA670 / UA702',
      'Restore',
      'Hotels',
      'The Grand',
      'Restore',
    ]);
    TestRenderer.act(() => byTestId(r, 'removed-offer-restore-x2')[0].props.onPress());
    assert.deepEqual(restored, ['x2']);
  });

  it('disables every Restore while one is in flight', () => {
    const r = render(RemovedOffersSection, {
      groups: removedOfferGroups(offers),
      restoringId: 'x1',
      onRestore: () => {},
    });
    assert.equal(byTestId(r, 'removed-offer-restore-x1')[0].props.disabled, true);
    assert.equal(byTestId(r, 'removed-offer-restore-x2')[0].props.disabled, true);
  });
});
