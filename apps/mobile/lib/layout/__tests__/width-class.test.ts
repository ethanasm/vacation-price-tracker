/* eslint-disable @typescript-eslint/no-require-imports */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';

require('../../../components/__tests__/_setup-rn-mocks.cjs');

const React = require('react') as typeof import('react');
const TestRenderer = require('react-test-renderer');
const RN = require('react-native') as { useWindowDimensions: () => { width: number } };
const { widthClassFor, useWidthClass, WIDTH_CLASS } =
  require('../width-class.ts') as typeof import('../width-class');

const originalUseWindowDimensions = RN.useWindowDimensions;
afterEach(() => {
  RN.useWindowDimensions = originalUseWindowDimensions;
});

test('widthClassFor boundaries match web', () => {
  const cases: Array<[number, string]> = [
    [0, 'compact'],
    [699, 'compact'],
    [700, 'medium'],
    [1099, 'medium'],
    [1100, 'expanded'],
    [1399, 'expanded'],
    [1400, 'wide'],
  ];
  for (const [px, expected] of cases) assert.equal(widthClassFor(px), expected, String(px));
  assert.deepEqual(WIDTH_CLASS, { compact: 0, medium: 700, expanded: 1100, wide: 1400 });
});

test('widthClassFor on realistic device widths', () => {
  assert.equal(widthClassFor(393), 'compact');
  assert.equal(widthClassFor(852), 'medium');
  assert.equal(widthClassFor(820), 'medium');
  assert.equal(widthClassFor(1024), 'medium');
  assert.equal(widthClassFor(1180), 'expanded');
  assert.equal(widthClassFor(1366), 'expanded');
});

test('useWidthClass follows the window width', () => {
  let seen: string | undefined;
  function Probe() {
    seen = useWidthClass();
    return null;
  }
  for (const [width, expected] of [
    [375, 'compact'],
    [1180, 'expanded'],
  ] as const) {
    RN.useWindowDimensions = () => ({ width });
    let r: { unmount: () => void } | undefined;
    TestRenderer.act(() => {
      r = TestRenderer.create(React.createElement(Probe));
    });
    assert.equal(seen, expected);
    TestRenderer.act(() => r!.unmount());
  }
});
