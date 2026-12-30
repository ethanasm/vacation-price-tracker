require('./_setup-rn-mocks.cjs');

const { describe, it, mock } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const TestRenderer = require('react-test-renderer');

const { ThemeProvider } = require('../../lib/theme/index.tsx');
const { FlightFiltersFields } = require('../aurora/flight-filters-fields.tsx');
const { HotelFiltersFields } = require('../aurora/hotel-filters-fields.tsx');
const { CollapsibleSection } = require('../aurora/collapsible-section.tsx');
const { FirstCheckPanel } = require('../aurora/first-check-panel.tsx');

const act = TestRenderer.act;

function render(node) {
  let r;
  act(() => {
    r = TestRenderer.create(React.createElement(ThemeProvider, null, node));
  });
  return r;
}
const all = (r, testID) => r.root.findAll((n) => typeof n.type === 'string' && n.props.testID === testID);
function one(r, testID) {
  const found = all(r, testID);
  assert.ok(found.length > 0, `no host element with testID ${testID}`);
  return found[0];
}
const texts = (r) =>
  r.root
    .findAllByType('rn-text')
    .map((n) => (Array.isArray(n.props.children) ? n.props.children.join('') : n.props.children));

/** Holds the value as the form screens do. */
function Held({ Component, initial, seen, ...props }) {
  const [value, setValue] = React.useState(initial);
  seen(value);
  return React.createElement(Component, { ...props, value, onChange: setValue, testIDPrefix: 't' });
}

const FLIGHT = {
  cabin: 'economy',
  stopsMode: 'any',
  airlines: [],
  airlineText: '',
  includeBasicFares: false,
  includeAgencyFares: false,
};
const HOTEL = { rooms: 1, adultsPerRoom: 2, minStarRating: 'any', roomTypes: [], views: ['Harbor'] };

describe('flight filters', () => {
  function setup(initial = FLIGHT) {
    let value;
    const r = render(
      React.createElement(Held, { Component: FlightFiltersFields, initial, seen: (v) => { value = v; } }),
    );
    return { r, value: () => value };
  }

  it('offers one stop as well as nonstop', () => {
    const { r, value } = setup();
    act(() => one(r, 't-stops-1').props.onPress());
    assert.equal(value().stopsMode, '1-stop');
  });

  it('picks an airline by name and removes it again', () => {
    const { r, value } = setup();
    act(() => one(r, 't-airlines').props.onChangeText('unit'));
    act(() => one(r, 't-airlines-option-UA').props.onPress());
    assert.deepEqual(value().airlines, ['UA']);
    assert.equal(value().airlineText, '');
    assert.ok(texts(r).includes('United'));
    act(() => one(r, 't-airlines-remove-UA').props.onPress());
    assert.deepEqual(value().airlines, []);
  });

  it('adds the typed name on Done, and says when there is no such airline', () => {
    const { r, value } = setup();
    act(() => one(r, 't-airlines').props.onChangeText('delta air lines'));
    act(() => one(r, 't-airlines').props.onSubmitEditing());
    assert.deepEqual(value().airlines, ['DL']);
    act(() => one(r, 't-airlines').props.onChangeText('qwerty'));
    act(() => one(r, 't-airlines').props.onSubmitEditing());
    assert.deepEqual(value().airlines, ['DL']);
    one(r, 't-airlines-error');
  });
});

describe('hotel filters', () => {
  it('stays one line until opened, then sets stars, rooms and room types', () => {
    let value;
    const r = render(
      React.createElement(Held, {
        Component: HotelFiltersFields,
        initial: HOTEL,
        travelers: 2,
        seen: (v) => { value = v; },
      }),
    );
    assert.ok(texts(r).includes('1 room for 2 adults · any rating · Harbor view'));
    assert.equal(all(r, 't-stars').length, 0);
    act(() => one(r, 't-hotel-filters').props.onPress());
    act(() => one(r, 't-stars').props.onPress());
    act(() => one(r, 't-stars-option-4').props.onPress());
    act(() => one(r, 't-room-types-king').props.onPress());
    // A view typed on web that isn't in the list can still be turned off.
    act(() => one(r, 't-views-harbor').props.onPress());
    assert.equal(value.minStarRating, '4');
    assert.deepEqual(value.roomTypes, ['King']);
    assert.deepEqual(value.views, []);
  });

  it("warns while closed when the rooms don't fit everyone", () => {
    const r = render(
      React.createElement(HotelFiltersFields, { value: HOTEL, onChange: () => {}, travelers: 3, testIDPrefix: 't' }),
    );
    assert.match(one(r, 't-rooms-warning').props.children, /fit 2 of your 3/);
  });
});

it('a closed section shows its summary only while it is on', () => {
  const section = (enabled, expanded) =>
    texts(
      render(
        React.createElement(CollapsibleSection, {
          title: 'Flight preferences',
          enabled,
          expanded,
          summary: 'Economy',
          onEnabledChange: () => {},
          onToggleExpanded: () => {},
        }),
      ),
    ).includes('Economy');
  assert.equal(section(true, false), true);
  assert.equal(section(true, true), false);
  assert.equal(section(false, false), false);
});

it('the first-price panel offers another check only once one has ended', () => {
  const trip = { status: 'active', origin_airport: 'SFO', destination_code: 'MUC' };
  const onRetry = mock.fn();
  const panel = (checking) =>
    render(React.createElement(FirstCheckPanel, { trip, history: [], trackFlights: true, checking, lastCheckAt: 0, onRetry }));
  const running = panel(true);
  one(running, 'initial-fetch-indicator');
  assert.ok(texts(running).includes('Finding prices for SFO to MUC'));
  assert.ok(!texts(running).includes('Check again'));
  const ended = panel(false);
  one(ended, 'first-check-empty');
  assert.ok(texts(ended).includes('Check again'));
});
