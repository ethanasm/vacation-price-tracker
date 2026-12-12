/**
 * useTheme / useThemedStyles under node:test. `react-native` can't load under
 * plain Node, so the component tests' stub is installed first (require, not
 * import, so it runs before the theme module resolves `react-native`), and
 * the stub's `useColorScheme` is swapped per test to drive the scheme.
 */
/* eslint-disable @typescript-eslint/no-require-imports */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';

require('../../../components/__tests__/_setup-rn-mocks.cjs');

const React = require('react') as typeof import('react');
const TestRenderer = require('react-test-renderer');
const RN = require('react-native') as { useColorScheme: () => string | null | undefined; useWindowDimensions: () => { width: number } };
const theme = require('../index.tsx') as typeof import('../index');
const { lightTokens, darkTokens } = require('../tokens') as typeof import('../tokens');

const originalUseColorScheme = RN.useColorScheme;
const originalUseWindowDimensions = RN.useWindowDimensions;
afterEach(() => {
  RN.useColorScheme = originalUseColorScheme;
  RN.useWindowDimensions = originalUseWindowDimensions;
});

function setScheme(s: string | null | undefined): void {
  RN.useColorScheme = () => s;
}

type Seen = { value?: import('../index').ThemeValue; styles?: { box: { backgroundColor: string } } };

const factory = (t: import('../tokens').Tokens) => ({ box: { backgroundColor: t.color.bg } });

function Probe({ seen }: { seen: Seen }) {
  seen.value = theme.useTheme();
  seen.styles = theme.useThemedStyles(factory);
  return null;
}

function renderUnderProvider(seen: Seen) {
  let r: { update: (el: unknown) => void; unmount: () => void } | undefined;
  const el = () =>
    React.createElement(theme.ThemeProvider, null, React.createElement(Probe, { seen }));
  TestRenderer.act(() => {
    r = TestRenderer.create(el());
  });
  return {
    rerender: () => TestRenderer.act(() => r!.update(el())),
    unmount: () => TestRenderer.act(() => r!.unmount()),
  };
}

test('themeFor maps the raw scheme to tokens (null/undefined -> light)', () => {
  assert.equal(theme.themeFor('dark').tokens, darkTokens);
  assert.equal(theme.themeFor('dark').scheme, 'dark');
  assert.equal(theme.themeFor('light').tokens, lightTokens);
  assert.equal(theme.themeFor(null).scheme, 'light');
  assert.equal(theme.themeFor(undefined).tokens, lightTokens);
  assert.equal(theme.themeFor('dark'), theme.themeFor('dark'), 'stable identity per scheme');
});

test('useTheme returns dark tokens when the scheme is dark', () => {
  setScheme('dark');
  const seen: Seen = {};
  const r = renderUnderProvider(seen);
  assert.equal(seen.value?.scheme, 'dark');
  assert.equal(seen.value?.tokens, darkTokens);
  assert.equal(seen.styles?.box.backgroundColor, darkTokens.color.bg);
  r.unmount();
});

test('useTheme returns light tokens when the scheme is light or unknown', () => {
  for (const s of ['light', null, undefined]) {
    setScheme(s);
    const seen: Seen = {};
    const r = renderUnderProvider(seen);
    assert.equal(seen.value?.scheme, 'light');
    assert.equal(seen.value?.tokens, lightTokens);
    r.unmount();
  }
});

test('useThemedStyles rebuilds when the scheme flips', () => {
  setScheme('light');
  const seen: Seen = {};
  const r = renderUnderProvider(seen);
  assert.equal(seen.styles?.box.backgroundColor, lightTokens.color.bg);
  setScheme('dark');
  r.rerender();
  assert.equal(seen.value?.scheme, 'dark');
  assert.equal(seen.styles?.box.backgroundColor, darkTokens.color.bg);
  r.unmount();
});

test('useTheme outside a provider falls back to light', () => {
  const seen: Seen = {};
  let r: { unmount: () => void } | undefined;
  TestRenderer.act(() => {
    r = TestRenderer.create(React.createElement(Probe, { seen }));
  });
  assert.equal(seen.value?.scheme, 'light');
  assert.equal(seen.value?.tokens, lightTokens);
  TestRenderer.act(() => r!.unmount());
});

test('useTheme exposes the width class from the window width', () => {
  for (const [width, expected] of [
    [393, 'compact'],
    [820, 'medium'],
    [1366, 'expanded'],
    [1440, 'wide'],
  ] as const) {
    RN.useWindowDimensions = () => ({ width });
    const seen: Seen = {};
    const r = renderUnderProvider(seen);
    assert.equal(seen.value?.widthClass, expected);
    r.unmount();
  }
});

test('useTheme defaults to compact under the stubbed iPhone width', () => {
  const seen: Seen = {};
  const r = renderUnderProvider(seen);
  assert.equal(seen.value?.widthClass, 'compact');
  r.unmount();
});

test('useThemedStyles keeps the same sheet across renders with an inline factory', () => {
  setScheme('light');
  const sheets: unknown[] = [];
  function InlineProbe() {
    sheets.push(theme.useThemedStyles((t) => ({ box: { backgroundColor: t.color.surface } })));
    return null;
  }
  let r: { update: (el: unknown) => void; unmount: () => void } | undefined;
  const el = () => React.createElement(theme.ThemeProvider, null, React.createElement(InlineProbe));
  TestRenderer.act(() => {
    r = TestRenderer.create(el());
  });
  TestRenderer.act(() => r!.update(el()));
  assert.equal(sheets.length, 2);
  assert.equal(sheets[0], sheets[1], 'an inline factory must not rebuild the sheet');
  TestRenderer.act(() => r!.unmount());
});
