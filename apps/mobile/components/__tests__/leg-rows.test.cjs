require('./_setup-rn-mocks.cjs');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const TestRenderer = require('react-test-renderer');
const { ThemeProvider } = require('../../lib/theme/index.tsx');
const { LegRows } = require('../aurora/leg-rows.tsx');

const opt = (n, day, price) => ({
  key: `${day}:${n}`,
  label: n,
  price,
  price_kind: 'from',
  departure_time: `${day}T11:45:00`,
  arrival_time: `${day}T15:00:00`,
  duration_minutes: 615,
  stops: 0,
  segments: [],
});

function trip(overrides = {}) {
  return {
    purchases: [],
    legs: [
      {
        id: 'leg-0',
        position: 0,
        origin: 'SFO',
        destination: 'NRT',
        depart_date: '2027-05-04',
        ticket_id: 't-0',
        picked_key: '2027-05-04:UA837',
        picked_label: 'UA837',
        board: { created_at: '2027-05-01T06:00:00Z', stale: false, options: [opt('UA837', '2027-05-04', '1446.00'), opt('NH7', '2027-05-04', '1510.00')] },
      },
      {
        id: 'leg-1',
        position: 1,
        origin: 'NRT',
        destination: 'SFO',
        depart_date: '2027-05-18',
        ticket_id: 't-0',
        picked_key: null,
        picked_label: null,
        board: { created_at: '2027-05-01T06:00:00Z', stale: false, options: [opt('UA838', '2027-05-18', '1446.00')] },
      },
    ],
    tickets: [{ id: 't-0', position: 0, kind: 'round_trip', leg_ids: ['leg-0', 'leg-1'], status: 'ok', price: '1446.00' }],
    ...overrides,
  };
}

function render(props) {
  const calls = { pick: [], grouping: [], retry: 0 };
  let r;
  TestRenderer.act(() => {
    r = TestRenderer.create(
      React.createElement(
        ThemeProvider,
        null,
        React.createElement(LegRows, {
          trip: trip(),
          busyLegId: null,
          onPick: (legId, key) => calls.pick.push([legId, key]),
          onGrouping: (legId, separate) => calls.grouping.push([legId, separate]),
          onRetry: () => {
            calls.retry += 1;
          },
          ...props,
        }),
      ),
    );
  });
  return { r, calls };
}

const byTestID = (r, id) => r.root.findAll((n) => n.props && n.props.testID === id && n.type === 'rn-pressable');
const press = (r, id) => TestRenderer.act(() => byTestID(r, id)[0].props.onPress());

describe('LegRows', () => {
  it('opens one row at a time and marks it expanded', () => {
    const { r } = render();
    assert.equal(byTestID(r, 'leg-row-0')[0].props.accessibilityState.expanded, false);
    press(r, 'leg-row-0');
    assert.equal(byTestID(r, 'leg-row-0')[0].props.accessibilityState.expanded, true);
    assert.equal(byTestID(r, 'leg-option-0-1').length, 1);
    press(r, 'leg-row-1');
    assert.equal(byTestID(r, 'leg-row-0')[0].props.accessibilityState.expanded, false);
    assert.equal(byTestID(r, 'leg-option-0-1').length, 0);
    assert.equal(byTestID(r, 'leg-option-1-0').length, 1);
  });

  it('marks the pick checked and passes a chosen key to onPick', () => {
    const { r, calls } = render();
    press(r, 'leg-row-0');
    assert.equal(byTestID(r, 'leg-option-0-0')[0].props.accessibilityState.checked, true);
    press(r, 'leg-option-0-1');
    press(r, 'leg-track-cheapest-0');
    assert.deepEqual(calls.pick, [
      ['leg-0', '2027-05-04:NH7'],
      ['leg-0', null],
    ]);
  });

  it('offers Track the cheapest only with a pick, and books a flight separately', () => {
    const { r, calls } = render();
    press(r, 'leg-row-1');
    assert.equal(byTestID(r, 'leg-track-cheapest-1').length, 0);
    press(r, 'leg-book-separately-1');
    assert.deepEqual(calls.grouping, [['leg-1', true]]);
  });

  it('locks a busy leg and shows one retry for a failed ticket', () => {
    const failed = trip({ tickets: [{ id: 't-0', position: 0, kind: 'round_trip', leg_ids: ['leg-0', 'leg-1'], status: 'failed' }] });
    const { r, calls } = render({ trip: failed, busyLegId: 'leg-0' });
    const retries = r.root.findAll((n) => n.type === 'rn-text' && n.props.children === 'Try again');
    assert.equal(retries.length, 1);
    press(r, 'leg-row-0');
    press(r, 'leg-option-0-1');
    assert.deepEqual(calls.pick, []);
  });
});
