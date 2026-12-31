/** Rows at the accessibility text sizes: their parts stack, so none breaks inside a word. */
require('./_setup-rn-mocks.cjs');
const { afterEach, it } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const RN = require('react-native');
const TestRenderer = require('react-test-renderer');
const { ThemeProvider } = require('../../lib/theme/index.tsx');
const { FlightRow } = require('../aurora/flight-row.tsx');
const { HotelRow } = require('../aurora/hotel-row.tsx');
const { ButtonRow } = require('../aurora/button-row.tsx');
const { FormField } = require('../aurora/form-field.tsx');

const original = RN.useWindowDimensions;
afterEach(() => {
  RN.useWindowDimensions = original;
});

const noop = () => {};
const HOTEL = { id: 'h1', name: 'Hotel Gracery', price: '900.00', rating: 4, description: 'Twin room' };
const FLIGHT = { id: 'f1', airline_code: 'AS', airline_name: 'Alaska', price: '512.00', stops: 0, itineraries: [] };
const ROWS = [
  [HotelRow, { offer: HOTEL, nights: 3, picked: false, cheapest: true, expanded: false, onPick: noop, onToggleDetails: noop }],
  [FlightRow, { offer: FLIGHT, selected: false, expanded: false, onPress: noop }],
];

/** The direction of the row that holds the name and the price. */
function direction([Row, props], fontScale) {
  RN.useWindowDimensions = () => ({ width: 402, height: 874, scale: 3, fontScale });
  let r;
  TestRenderer.act(() => {
    r = TestRenderer.create(React.createElement(ThemeProvider, null, React.createElement(Row, props)));
  });
  const name = props.offer.name ?? props.offer.airline_name;
  let node = r.root.find((n) => n.type === 'rn-text' && n.props.children === name);
  const holdsPrice = (n) => n.findAll((t) => t.type === 'rn-text' && String(t.props.children).startsWith('$')).length > 0;
  while (typeof node.type !== 'string' || !holdsPrice(node)) node = node.parent;
  return RN.StyleSheet.flatten(node.props.style).flexDirection;
}

it('puts the price beside the name, and under it at the accessibility text sizes', () => {
  for (const row of ROWS) {
    assert.equal(direction(row, 1), 'row');
    assert.equal(direction(row, 2), 'column');
  }
});

function render(element, fontScale) {
  RN.useWindowDimensions = () => ({ width: 402, height: 874, scale: 3, fontScale });
  let r;
  TestRenderer.act(() => {
    r = TestRenderer.create(React.createElement(ThemeProvider, null, element));
  });
  return r;
}
const styleOf = (node) => RN.StyleSheet.flatten(node.props.style) ?? {};

it('gives each button of a form its own line at the accessibility text sizes, and skips an absent one', () => {
  const row = React.createElement(ButtonRow, null, React.createElement('button', { key: 'a' }), null, React.createElement('button', { key: 'b' }));
  const at = (scale) => render(row, scale).root.find((n) => typeof n.type === 'string' && n.props.testID === 'button-row');
  assert.equal(styleOf(at(1)).flexDirection, 'row');
  assert.equal(styleOf(at(2)).flexDirection, undefined);
  assert.equal(at(1).children.length, 2);
});

it('puts a field button under the field at the accessibility text sizes', () => {
  const field = React.createElement(FormField, { label: 'Price', value: '4300', onChangeText: noop, right: React.createElement('button') });
  const rowOf = (scale) => {
    const holders = [];
    for (let node = render(field, scale).root.findByType('button').parent; node; node = node.parent) {
      if (typeof node.type === 'string') holders.push(node);
    }
    return [styleOf(holders[1]).flexDirection, styleOf(holders[1].findByType('rn-textinput')).flex];
  };
  assert.deepEqual(rowOf(1), ['row', 1]);
  assert.deepEqual(rowOf(2), [undefined, undefined]);
});
