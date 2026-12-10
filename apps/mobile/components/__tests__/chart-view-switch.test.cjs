require('./_setup-rn-mocks.cjs');

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const TestRenderer = require('react-test-renderer');

const { ThemeProvider } = require('../../lib/theme/index.tsx');
const { ChartViewSwitch } = require('../aurora/chart-view-switch.tsx');

function render(props) {
  let r;
  TestRenderer.act(() => {
    r = TestRenderer.create(
      React.createElement(ThemeProvider, null, React.createElement(ChartViewSwitch, props)),
    );
  });
  return r;
}
const buttons = (r) => r.root.findAllByType('rn-pressable');

describe('ChartViewSwitch', () => {
  it('renders one toggle button per view, labelled, with the active one selected', () => {
    const r = render({ views: ['total', 'flight', 'hotel'], value: 'flight', onChange: () => {} });
    const b = buttons(r);
    assert.deepEqual(
      b.map((n) => n.props.accessibilityLabel),
      ['Total', 'Flight', 'Hotel'],
    );
    assert.ok(b.every((n) => n.props.accessibilityRole === 'button'));
    assert.deepEqual(
      b.map((n) => n.props.accessibilityState.selected),
      [false, true, false],
    );
  });

  it('only renders the views it is given', () => {
    const r = render({ views: ['total', 'flight'], value: 'total', onChange: () => {} });
    assert.equal(buttons(r).length, 2);
  });

  it('reports the pressed view', () => {
    const seen = [];
    const r = render({ views: ['total', 'flight', 'hotel'], value: 'total', onChange: (v) => seen.push(v) });
    TestRenderer.act(() => {
      buttons(r)[2].props.onPress();
    });
    assert.deepEqual(seen, ['hotel']);
  });

  it('labels the group "Chart view" without a radio role', () => {
    const r = render({ views: ['total', 'flight'], value: 'total', onChange: () => {} });
    const group = r.root.findAll((n) => n.props.accessibilityLabel === 'Chart view');
    assert.ok(group.length > 0);
    assert.ok(group.every((n) => n.props.accessibilityRole !== 'radiogroup'));
  });
});
