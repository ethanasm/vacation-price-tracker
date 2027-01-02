require('./_setup-rn-mocks.cjs');

const { describe, it, mock } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const TestRenderer = require('react-test-renderer');

const { ThemeProvider } = require('../../lib/theme/index.tsx');
const { DateField } = require('../aurora/date-field.tsx');
const { DateRangeField } = require('../aurora/date-range-field.tsx');
const { PriceAlertCard } = require('../aurora/price-alert-card.tsx');
const { AlertLine } = require('../aurora/alert-line.tsx');
const { AirportField } = require('../aurora/airport-field.tsx');
const { SelectField } = require('../aurora/select-field.tsx');

function render(node) {
  let r;
  TestRenderer.act(() => {
    r = TestRenderer.create(React.createElement(ThemeProvider, null, node));
  });
  return r;
}
function byTestId(r, testID) {
  const found = r.root.findAll((n) => typeof n.type === 'string' && n.props.testID === testID);
  assert.ok(found.length > 0, `no host element with testID ${testID}`);
  return found[0];
}
function texts(r) {
  return r.root
    .findAllByType('rn-text')
    .map((n) => (Array.isArray(n.props.children) ? n.props.children.join('') : n.props.children));
}

describe('DateField', () => {
  const props = {
    label: 'Depart',
    value: '2026-08-22',
    minDate: '2026-08-10',
    maxDate: '2026-09-10',
    testID: 'df',
  };

  it('shows the formatted value and the visible month', () => {
    const r = render(React.createElement(DateField, { ...props, onChange: () => {} }));
    const rendered = texts(r);
    assert.ok(rendered.includes('Aug 22, 2026'));
    assert.ok(rendered.includes('August 2026'));
  });

  it('shows the placeholder when empty', () => {
    const r = render(
      React.createElement(DateField, { ...props, value: '', placeholder: 'Select date', onChange: () => {} }),
    );
    assert.ok(texts(r).includes('Select date'));
  });

  it('selects an in-range day as YYYY-MM-DD', () => {
    const onChange = mock.fn();
    const r = render(React.createElement(DateField, { ...props, onChange }));
    TestRenderer.act(() => byTestId(r, 'df-day-25').props.onPress());
    assert.equal(onChange.mock.callCount(), 1);
    assert.equal(onChange.mock.calls[0].arguments[0], '2026-08-25');
  });

  it('ignores presses on days outside [minDate, maxDate]', () => {
    const onChange = mock.fn();
    const r = render(React.createElement(DateField, { ...props, onChange }));
    // Aug 5 is before the Aug 10 floor.
    TestRenderer.act(() => byTestId(r, 'df-day-5').props.onPress());
    assert.equal(onChange.mock.callCount(), 0);
  });

  it('steps months forward but not past the range', () => {
    const r = render(React.createElement(DateField, { ...props, onChange: () => {} }));
    TestRenderer.act(() => byTestId(r, 'df-next-month').props.onPress());
    assert.ok(texts(r).includes('September 2026'));
    // October is entirely after maxDate, so next is now a no-op.
    TestRenderer.act(() => byTestId(r, 'df-next-month').props.onPress());
    assert.ok(texts(r).includes('September 2026'));
    // Back to August, then July is entirely before minDate — another no-op.
    TestRenderer.act(() => byTestId(r, 'df-prev-month').props.onPress());
    TestRenderer.act(() => byTestId(r, 'df-prev-month').props.onPress());
    assert.ok(texts(r).includes('August 2026'));
  });

  it('lays out six weeks in every month, so the sheet keeps its height', () => {
    // February 2026 fits in four weeks; August 2026 needs six.
    for (const value of ['2026-02-10', '2026-08-22']) {
      const r = render(
        React.createElement(DateField, { ...props, value, minDate: '2026-01-01', maxDate: '2026-12-31', onChange: () => {} }),
      );
      const days = r.root.findAll(
        (n) => typeof n.type === 'string' && /^df-day-\d+$/.test(n.props.testID ?? ''),
      ).length;
      const pads = r.root.findAll(
        (n) =>
          n.type === 'rn-view' &&
          Array.isArray(n.props.style) &&
          n.props.style.some((st) => st && st.minHeight === 48),
      ).length;
      assert.equal(days + pads, 42, value);
    }
  });

  it('jumps to a month from the month list in one tap, and says which', () => {
    const { AccessibilityInfo } = require('react-native');
    AccessibilityInfo.announcements.length = 0;
    const r = render(React.createElement(DateField, { ...props, onChange: () => {} }));
    TestRenderer.act(() => byTestId(r, 'df-month').props.onPress());
    // Only months with a day in range are offered.
    byTestId(r, 'df-month-2026-8');
    byTestId(r, 'df-month-2026-9');
    assert.equal(r.root.findAll((n) => n.props && n.props.testID === 'df-month-2026-7').length, 0);
    TestRenderer.act(() => byTestId(r, 'df-month-2026-9').props.onPress());
    assert.ok(texts(r).includes('September 2026'));
    assert.equal(r.root.findAll((n) => n.props && n.props.testID === 'df-month-list').length, 0);
    byTestId(r, 'df-day-5');
    assert.deepEqual(AccessibilityInfo.announcements, ['September 2026']);
  });

  it('announces the month when the steppers change it', () => {
    const { AccessibilityInfo } = require('react-native');
    AccessibilityInfo.announcements.length = 0;
    const r = render(React.createElement(DateField, { ...props, onChange: () => {} }));
    TestRenderer.act(() => byTestId(r, 'df-next-month').props.onPress());
    assert.deepEqual(AccessibilityInfo.announcements, ['September 2026']);
  });

  it('keeps the month name a plain label when the range is one month or empty', () => {
    for (const [minDate, maxDate] of [
      ['2026-08-10', '2026-08-20'],
      ['2026-09-10', '2026-08-20'],
    ]) {
      const r = render(React.createElement(DateField, { ...props, minDate, maxDate, onChange: () => {} }));
      const name = byTestId(r, 'df-month');
      assert.equal(name.props.disabled, true);
      assert.equal(r.root.findAll((n) => n.props && n.props.testID === 'df-month-list').length, 0);
    }
  });

  it('opens on a month in range when the saved date is outside it', () => {
    const r = render(
      React.createElement(DateField, { ...props, value: '2026-06-01', onChange: () => {} }),
    );
    assert.ok(texts(r).includes('August 2026'));
  });
});

describe('AirportField', () => {
  it('suggests airports once two characters are typed and fills the code on pick', () => {
    let value = '';
    const onChangeText = mock.fn((v) => {
      value = v;
    });
    const r = render(
      React.createElement(AirportField, { label: 'From', value, onChangeText, testID: 'af' }),
    );
    TestRenderer.act(() => byTestId(r, 'af').props.onChangeText('sea'));
    const option = byTestId(r, 'af-option-SEA');
    TestRenderer.act(() => option.props.onPressIn());
    const calls = onChangeText.mock.calls.map((c) => c.arguments[0]);
    assert.deepEqual(calls, ['sea', 'SEA']);
  });

  it('says so when no airport matches', () => {
    const r = render(
      React.createElement(AirportField, { label: 'From', value: '', onChangeText: () => {}, testID: 'af' }),
    );
    TestRenderer.act(() => byTestId(r, 'af').props.onChangeText('xyzzy'));
    assert.ok(byTestId(r, 'af-no-results'));
  });

  it('shows no suggestions for short queries', () => {
    const r = render(
      React.createElement(AirportField, { label: 'From', value: '', onChangeText: () => {}, testID: 'af' }),
    );
    TestRenderer.act(() => byTestId(r, 'af').props.onChangeText('s'));
    const dropdowns = r.root.findAll((n) => typeof n.type === 'string' && n.props.testID === 'af-suggestions');
    assert.equal(dropdowns.length, 0);
  });
});

describe('SelectField', () => {
  const options = [
    { value: '1', label: '1 Adult' },
    { value: '2', label: '2 Adults' },
    { value: '3', label: '3 Adults' },
  ];

  it('shows the selected label and fires onChange for a tapped option', () => {
    const onChange = mock.fn();
    const r = render(
      React.createElement(SelectField, { label: 'Adults', value: '2', options, onChange, testID: 'sf' }),
    );
    assert.ok(texts(r).includes('2 Adults'));
    TestRenderer.act(() => byTestId(r, 'sf-option-3').props.onPress());
    assert.equal(onChange.mock.callCount(), 1);
    assert.equal(onChange.mock.calls[0].arguments[0], '3');
  });
});

describe('DateRangeField', () => {
  function Harness({ onDates }) {
    const [dates, setDates] = React.useState(['', '']);
    return React.createElement(DateRangeField, {
      departDate: dates[0],
      returnDate: dates[1],
      onChange: (d, r) => { setDates([d, r]); onDates(d, r); },
      minDate: '2026-08-10',
      maxDate: '2027-08-01',
      testIDPrefix: 'trip',
    });
  }

  it('asks for the departure, then the return, then closes and says the nights', () => {
    const onDates = mock.fn();
    const r = render(React.createElement(Harness, { onDates }));
    const sheetOpen = () => r.root.findAll((n) => n.props && n.props.transparent && 'visible' in n.props)[0].props.visible;
    TestRenderer.act(() => byTestId(r, 'trip-depart-input').props.onPress());
    assert.equal(sheetOpen(), true);
    assert.ok(texts(r).includes('Pick your departure'));
    TestRenderer.act(() => byTestId(r, 'trip-depart-input-day-20').props.onPress());
    assert.ok(texts(r).includes('Pick your return'));
    TestRenderer.act(() => byTestId(r, 'trip-return-input-day-27').props.onPress());
    assert.equal(sheetOpen(), false);
    assert.deepEqual(onDates.mock.calls.at(-1).arguments, ['2026-08-20', '2026-08-27']);
    assert.ok(texts(r).includes('7 nights'));
  });
});

describe('PriceAlertCard', () => {
  const value = { enabled: true, type: 'trip_total', price: '' };

  it('passes on a typed price as a number only', () => {
    const onChange = mock.fn();
    const r = render(React.createElement(PriceAlertCard, { value, onChange, testIDPrefix: 'trip' }));
    TestRenderer.act(() => byTestId(r, 'trip-alert-price').props.onChangeText('$3,000'));
    assert.deepEqual(onChange.mock.calls[0].arguments[0], { ...value, price: '3,000' });
  });

  it('says what is wrong with the price', () => {
    const r = render(React.createElement(PriceAlertCard, { value, onChange: () => {}, error: 'Enter a price', testIDPrefix: 'trip' }));
    assert.ok(texts(r).includes('Enter a price'));
  });

  it('hides the price and the reason while the alert is off', () => {
    const off = { ...value, enabled: false };
    const r = render(
      React.createElement(PriceAlertCard, { value: off, onChange: () => {}, adjustmentReason: 'Because', testIDPrefix: 'trip' }),
    );
    assert.equal(r.root.findAll((n) => n.props && n.props.testID === 'trip-alert-price').length, 0);
    assert.ok(!texts(r).includes('Because'));
  });
});

describe('AlertLine', () => {
  it('says why a price was refused', () => {
    const onSave = mock.fn(async () => true);
    const trip = { alert: { threshold_type: 'trip_total', threshold_value: '185.25' }, purchases: [] };
    const r = render(React.createElement(AlertLine, { trip, prices: { total: 200, flight: null, hotel: 200 }, onSave }));
    assert.ok(texts(r).includes('Alert me below $185.25'));
    TestRenderer.act(() => byTestId(r, 'alert-change').props.onPress());
    for (const [typed, line] of [
      ['0', 'Enter a price above $0'],
      ['100000000', 'Enter a price up to $99,999,999'],
      ['1,850,25', 'Enter a price like 185.25 or 185,25'],
    ]) {
      TestRenderer.act(() => byTestId(r, 'alert-price').props.onChangeText(typed));
      TestRenderer.act(() => byTestId(r, 'alert-save').props.onPress());
      assert.ok(texts(r).includes(line), line);
    }
    assert.equal(onSave.mock.callCount(), 0);
  });
});
