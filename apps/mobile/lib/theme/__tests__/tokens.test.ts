import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  tokens,
  lightTokens,
  darkTokens,
  formatUsd,
  resolveScheme,
  tokensFor,
  type Tokens,
} from '../tokens';

// --- WCAG 2.x contrast -------------------------------------------------------

function channel(v: number): number {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  assert.ok(m, `expected #RRGGBB, got ${hex}`);
  const n = parseInt(m[1], 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

type ColorKey = keyof Tokens['color'];
const TEXT: ColorKey[] = ['ink', 'muted', 'blue', 'go', 'hold', 'stop'];
const BACKGROUNDS: ColorKey[] = ['bg', 'surface', 'soft'];

// The spec's light go (#00794F) and hold (#C2410C) measure 4.00 and 3.80 on
// light soft (#D9DDE2). The values stay verbatim; instead go/hold text must
// never sit on soft — wf.css only ever puts ink text on soft. Light only: both
// pairs pass in dark.
const EXCLUDED = new Set(['light:go/soft', 'light:hold/soft']);

const THEMES = [
  ['light', lightTokens],
  ['dark', darkTokens],
] as const;

for (const [name, t] of THEMES) {
  test(`${name}: every text colour reads at 4.5:1 on bg, surface and soft`, () => {
    for (const fg of TEXT) {
      for (const bg of BACKGROUNDS) {
        if (EXCLUDED.has(`${name}:${fg}/${bg}`)) continue;
        const ratio = contrast(t.color[fg], t.color[bg]);
        assert.ok(ratio >= 4.5, `${name} ${fg} on ${bg}: ${ratio.toFixed(2)}`);
      }
    }
  });

  test(`${name}: onStatus reads at 4.5:1 on go, hold and stop fills`, () => {
    for (const fill of ['go', 'hold', 'stop'] as const) {
      const ratio = contrast(t.color.onStatus, t.color[fill]);
      assert.ok(ratio >= 4.5, `${name} onStatus on ${fill}: ${ratio.toFixed(2)}`);
    }
  });

  test(`${name}: band text and the primary button read at 4.5:1`, () => {
    for (const fg of ['signInk', 'signMuted'] as const) {
      const ratio = contrast(t.color[fg], t.color.sign);
      assert.ok(ratio >= 4.5, `${name} ${fg} on sign: ${ratio.toFixed(2)}`);
    }
    const pri = contrast(t.color.onPrimary, t.color.primary);
    assert.ok(pri >= 4.5, `${name} onPrimary on primary: ${pri.toFixed(2)}`);
  });
}

test('the two excluded light pairs really do fail, so the exclusion stays honest', () => {
  assert.ok(contrast(lightTokens.color.go, lightTokens.color.soft) < 4.5);
  assert.ok(contrast(lightTokens.color.hold, lightTokens.color.soft) < 4.5);
});

// --- values ------------------------------------------------------------------

test('light colours match the spec token table', () => {
  assert.deepEqual(
    {
      sign: lightTokens.color.sign,
      signInk: lightTokens.color.signInk,
      signMuted: lightTokens.color.signMuted,
      bg: lightTokens.color.bg,
      surface: lightTokens.color.surface,
      soft: lightTokens.color.soft,
      line: lightTokens.color.line,
      ink: lightTokens.color.ink,
      muted: lightTokens.color.muted,
      blue: lightTokens.color.blue,
      go: lightTokens.color.go,
      hold: lightTokens.color.hold,
      stop: lightTokens.color.stop,
      onStatus: lightTokens.color.onStatus,
      primary: lightTokens.color.primary,
      onPrimary: lightTokens.color.onPrimary,
    },
    {
      sign: '#FFCE00',
      signInk: '#1B1D21',
      signMuted: '#4A4530',
      bg: '#EEF0F2',
      surface: '#FFFFFF',
      soft: '#D9DDE2',
      line: '#D9DDE2',
      ink: '#1B1D21',
      muted: '#555B66',
      blue: '#0057B8',
      go: '#00794F',
      hold: '#C2410C',
      stop: '#B3261E',
      onStatus: '#FFFFFF',
      primary: '#1B1D21',
      onPrimary: '#FFCE00',
    },
  );
});

test('dark colours match the spec token table; the band keeps its light values', () => {
  assert.deepEqual(
    {
      sign: darkTokens.color.sign,
      signInk: darkTokens.color.signInk,
      signMuted: darkTokens.color.signMuted,
      bg: darkTokens.color.bg,
      surface: darkTokens.color.surface,
      soft: darkTokens.color.soft,
      line: darkTokens.color.line,
      ink: darkTokens.color.ink,
      muted: darkTokens.color.muted,
      blue: darkTokens.color.blue,
      go: darkTokens.color.go,
      hold: darkTokens.color.hold,
      stop: darkTokens.color.stop,
      onStatus: darkTokens.color.onStatus,
      primary: darkTokens.color.primary,
      onPrimary: darkTokens.color.onPrimary,
    },
    {
      sign: '#FFCE00',
      signInk: '#1B1D21',
      signMuted: '#4A4530',
      bg: '#111316',
      surface: '#1E2126',
      soft: '#33383F',
      line: '#33383F',
      ink: '#F4F5F6',
      muted: '#A9AFB8',
      blue: '#7DB7FF',
      go: '#4ADE9B',
      hold: '#FF9A62',
      stop: '#FF8F85',
      onStatus: '#111316',
      primary: '#FFCE00',
      onPrimary: '#1B1D21',
    },
  );
});

test('scrim is a translucent overlay in both themes', () => {
  assert.match(lightTokens.color.scrim, /^rgba\(/);
  assert.match(darkTokens.color.scrim, /^rgba\(/);
});

test('light and dark share one shape, key for key', () => {
  const shape = (o: unknown): unknown =>
    o !== null && typeof o === 'object'
      ? Object.fromEntries(Object.keys(o).sort().map((k) => [k, shape((o as Record<string, unknown>)[k])]))
      : typeof o;
  assert.deepEqual(shape(darkTokens), shape(lightTokens));
});

test('radius, spacing and type match the spec', () => {
  for (const t of [lightTokens, darkTokens]) {
    assert.equal(t.radius.panel, 8);
    assert.equal(t.radius.control, 8);
    assert.equal(t.radius.chip, 6);
    assert.equal(t.radius.tag, 4);
    assert.equal(t.radius.sheet, 16);
    assert.deepEqual({ ...t.space }, { 1: 4, 2: 8, 3: 12, 4: 16, 5: 20, 6: 24, 8: 32 });
    assert.deepEqual({ ...t.type.priceDisplay.byWidth }, { compact: 64, medium: 64, expanded: 58, wide: 80 });
    assert.equal(t.type.priceDisplay.weight, 900);
    assert.deepEqual({ ...t.type.routeCodesHeader.byWidth }, { compact: 44, medium: 56, expanded: 64, wide: 64 });
    assert.deepEqual({ ...t.type.pageTitle.byWidth }, { compact: 32, medium: 44, expanded: 44, wide: 44 });
    assert.equal(t.type.routeCodesRow.fontSize, 24);
    assert.equal(t.type.verdictHeadline.weight, 800);
    assert.equal(t.type.rowTotal.fontSize, 20);
    assert.equal(t.type.dialogTitle.weight, 800);
    assert.equal(t.type.sectionTitle.fontSize, 18);
    assert.equal(t.type.body.fontSize, 15);
    assert.equal(t.type.body.lineHeight, 21);
    assert.equal(t.type.secondary.fontSize, 14.5);
    assert.equal(t.type.secondarySmall.fontSize, 13.5);
    assert.equal(t.type.caption.fontSize, 13);
    assert.equal(t.type.chip.fontSize, 12.5);
  }
});

test('nothing in the type scale is under 12.5', () => {
  for (const r of Object.values(lightTokens.type)) assert.ok(r.fontSize >= 12.5, `${r.fontSize}`);
});

test('Overpass 500-900 are registered; legacy 400 aliases 500', () => {
  assert.equal(lightTokens.font[500], 'Overpass_500Medium');
  assert.equal(lightTokens.font[600], 'Overpass_600SemiBold');
  assert.equal(lightTokens.font[700], 'Overpass_700Bold');
  assert.equal(lightTokens.font[800], 'Overpass_800ExtraBold');
  assert.equal(lightTokens.font[900], 'Overpass_900Black');
  assert.equal(lightTokens.font[400], 'Overpass_500Medium');
});

// --- legacy aliases (remove in P6) ------------------------------------------

test('legacy Aurora colour keys point at Wayfinding values', () => {
  for (const t of [lightTokens, darkTokens]) {
    const c = t.color;
    assert.equal(c.pageBg, c.bg);
    assert.equal(c.card, c.surface);
    assert.equal(c.textStrong, c.ink);
    assert.equal(c.textMuted, c.muted);
    assert.equal(c.hairline, c.line);
    assert.equal(c.success, c.go);
    assert.equal(c.destructive, c.stop);
    assert.equal(c.warning, c.hold);
    assert.equal(c.primaryDeep, c.primary);
  }
});

test('legacy gradients are flat two-stop tuples usable by expo-linear-gradient', () => {
  assert.deepEqual(lightTokens.gradient.primary, ['#1B1D21', '#1B1D21']);
  assert.deepEqual(darkTokens.gradient.primary, ['#FFCE00', '#FFCE00']);
  assert.equal(lightTokens.gradient.totalCard.length, 2);
});

test('legacy shadows carry no elevation', () => {
  for (const s of Object.values(lightTokens.shadow)) {
    assert.equal(s.shadowOpacity, 0);
    assert.equal(s.elevation, 0);
  }
});

test('legacy radius and type keys map onto the Wayfinding scale', () => {
  assert.equal(tokens.radius.card, tokens.radius.panel);
  assert.equal(tokens.radius.pill, tokens.radius.control);
  assert.equal(tokens.radius.badge, tokens.radius.chip);
  assert.equal(tokens.type.h1.fontSize, tokens.type.pageTitle.fontSize);
  assert.equal(typeof tokens.font[tokens.type.h1.weight], 'string');
});

test('airline monogram chips carry the original-mark gradients', () => {
  assert.deepEqual(tokens.airline.AS.colors, ['#10617F', '#093247']);
  assert.deepEqual(tokens.airline.UA.colors, ['#2456C9', '#13357F']);
  assert.deepEqual(tokens.airline.DL.colors, ['#C8102E', '#7A0A1C']);
});

// --- scheme helpers ----------------------------------------------------------

test('tokens stays an alias of the light set', () => {
  assert.equal(tokens, lightTokens);
});

test('resolveScheme falls back to light for anything but "dark"', () => {
  assert.equal(resolveScheme('dark'), 'dark');
  assert.equal(resolveScheme('light'), 'light');
  assert.equal(resolveScheme(null), 'light');
  assert.equal(resolveScheme(undefined), 'light');
  assert.equal(resolveScheme('unspecified'), 'light');
});

test('tokensFor picks the set for the scheme', () => {
  assert.equal(tokensFor('dark'), darkTokens);
  assert.equal(tokensFor('light'), lightTokens);
});

test('formatUsd renders the verified behavioral totals without decimals', () => {
  assert.equal(formatUsd(789), '$789');
  assert.equal(formatUsd(754), '$754');
  assert.equal(formatUsd(680), '$680');
  assert.equal(formatUsd(1838), '$1,838');
});

test('token objects are frozen so screens cannot mutate the shared source', () => {
  for (const t of [lightTokens, darkTokens]) {
    assert.ok(Object.isFrozen(t));
    assert.ok(Object.isFrozen(t.color));
    assert.ok(Object.isFrozen(t.radius));
    assert.ok(Object.isFrozen(t.type.body));
    assert.ok(Object.isFrozen(t.shadow.cardOnCanvas));
  }
});
