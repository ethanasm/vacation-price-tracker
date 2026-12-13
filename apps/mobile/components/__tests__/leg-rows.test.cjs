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

  // The rendered text in reading order, nested Text included.
  const textOf = (node) =>
    node.children.map((child) => (typeof child === 'string' ? child : textOf(child))).join('');
  const viewByTestID = (r, id) => r.root.findAll((n) => n.props && n.props.testID === id)[0];

  it("shows a shared ticket's price once, over the rows", () => {
    const { r } = render();
    const ticket = viewByTestID(r, 'ticket-price-0');
    assert.match(textOf(ticket), /One ticket for both flights/);
    assert.match(textOf(ticket), /\$1,446/);
    assert.doesNotMatch(textOf(byTestID(r, 'leg-row-0')[0]), /\$/);
    assert.doesNotMatch(textOf(byTestID(r, 'leg-row-1')[0]), /\$/);
  });

  it('keeps a price on the row of a flight booked on its own', () => {
    const split = trip({
      tickets: [
        { id: 't-0', position: 0, kind: 'one_way', leg_ids: ['leg-0'], status: 'ok', price: '900.00' },
        { id: 't-1', position: 1, kind: 'one_way', leg_ids: ['leg-1'], status: 'pricing', price: '600.00' },
      ],
    });
    split.legs[1].ticket_id = 't-1';
    const { r } = render({ trip: split });
    assert.equal(viewByTestID(r, 'ticket-price-0'), undefined);
    assert.match(textOf(byTestID(r, 'leg-row-0')[0]), /\$900/);
    assert.match(textOf(byTestID(r, 'leg-row-1')[0]), /Pricing/);
    assert.doesNotMatch(textOf(byTestID(r, 'leg-row-1')[0]), /\$600/);
  });

  it('keeps each time on the flight line whole', () => {
    const { r } = render();
    const line = textOf(viewByTestID(r, 'leg-flight-0'));
    assert.match(line, /UA837/);
    assert.ok(line.includes(', 11:45a\u00A0to\u00A03:00p, nonstop'), line);
  });

  it('shows no ticket price once the flights are bought', () => {
    const { r } = render({ trip: trip({ purchases: [{ kind: 'flight' }] }) });
    assert.equal(viewByTestID(r, 'ticket-price-0'), undefined);
  });

  it('names the airline on a row and on an option, with its logo', () => {
    const named = trip();
    named.legs[0].board.options = named.legs[0].board.options.map((o) => ({ ...o, carriers: [o.label.slice(0, 2)] }));
    const { r } = render({ trip: named });
    assert.match(textOf(viewByTestID(r, 'leg-flight-0')), /United UA837/);
    const logo = (node) => node.findAll((n) => n.props && n.props.source && /\/UA\.png$/.test(n.props.source.uri || ''));
    assert.ok(logo(byTestID(r, 'leg-row-0')[0]).length > 0);
    press(r, 'leg-row-0');
    assert.match(textOf(viewByTestID(r, 'leg-option-meta-0-0')), /United UA837/);
    assert.match(textOf(viewByTestID(r, 'leg-option-meta-0-1')), /ANA NH7/);
  });

  it('names both airlines of a mixed itinerary', () => {
    const mixed = trip();
    mixed.legs[1].board.options = [{ ...mixed.legs[1].board.options[0], label: 'NH96 + UA876', carriers: ['NH', 'UA'] }];
    const { r } = render({ trip: mixed });
    assert.match(textOf(viewByTestID(r, 'leg-flight-1')), /Cheapest today: ANA & United NH96 \+ UA876/);
    press(r, 'leg-row-1');
    assert.match(textOf(viewByTestID(r, 'leg-option-meta-1-0')), /ANA & United/);
  });

  function interleaved(shared = {}) {
    const base = trip();
    const third = { ...base.legs[1], id: 'leg-2', position: 2, origin: 'KIX', destination: 'SFO', ticket_id: 't-0' };
    const middle = { ...base.legs[1], origin: 'NRT', destination: 'KIX', ticket_id: 't-1' };
    return {
      purchases: [],
      legs: [base.legs[0], middle, third],
      tickets: [
        { id: 't-0', position: 0, kind: 'multi_city', leg_ids: ['leg-0', 'leg-2'], status: 'ok', price: '1477.00', ...shared },
        { id: 't-1', position: 1, kind: 'one_way', leg_ids: ['leg-1'], status: 'ok', price: '74.00' },
      ],
    };
  }
  const withTicket = (ticket) => trip({ tickets: [{ id: 't-0', position: 0, kind: 'round_trip', leg_ids: ['leg-0', 'leg-1'], ...ticket }] });

  it('interleaved tickets: one heading for the shared ticket, the separate leg keeps its price', () => {
    const { r } = render({ trip: interleaved() });
    assert.equal(viewByTestID(r, 'ticket-price-1'), undefined);
    assert.match(textOf(viewByTestID(r, 'ticket-price-0')), /One ticket for SFO to NRT and KIX to SFO\$1,477/);
    assert.match(textOf(byTestID(r, 'leg-row-1')[0]), /\$74/);
    assert.doesNotMatch(textOf(byTestID(r, 'leg-row-2')[0]), /\$/);
  });

  it('keeps the heading but no price for an unlisted pick or a failed check', () => {
    const unlisted = withTicket({ status: 'pick_not_found', price: null });
    unlisted.legs[0].picked_key = '2027-05-04:GONE';
    for (const t of [unlisted, withTicket({ status: 'failed', price: '1446.00' })]) {
      const { r } = render({ trip: t });
      const heading = textOf(viewByTestID(r, 'ticket-price-0'));
      assert.match(heading, /One ticket for both flights/);
      assert.doesNotMatch(heading, /\$/);
    }
  });

  it('says Pricing once, over the rows, while the shared ticket is priced', () => {
    const { r } = render({ trip: withTicket({ status: 'pricing', price: '1446.00' }) });
    assert.match(textOf(viewByTestID(r, 'ticket-price-0')), /Pricing/);
    assert.doesNotMatch(textOf(byTestID(r, 'leg-row-0')[0]), /Pricing/);
  });

  it("puts a fallback source's tag with the ticket price", () => {
    const { r } = render({ trip: withTicket({ status: 'ok', price: '1446.00', provider: 'skiplagged' }) });
    assert.match(textOf(viewByTestID(r, 'ticket-price-0')), /via Skiplagged today/);
    assert.doesNotMatch(textOf(byTestID(r, 'leg-row-0')[0]), /Skiplagged/);
  });

  it("shows a stale return's outbound, without the return's times or logos", () => {
    const stale = trip();
    stale.legs[1].board.stale = true;
    stale.legs[1].board.options = stale.legs[1].board.options.map((o) => ({ ...o, carriers: ['UA'] }));
    const { r } = render({ trip: stale });
    assert.equal(textOf(viewByTestID(r, 'leg-flight-1')), 'Updating for UA837');
    assert.equal(byTestID(r, 'leg-row-1')[0].findAll((n) => n.props && n.props.source).length, 0);
  });
});
