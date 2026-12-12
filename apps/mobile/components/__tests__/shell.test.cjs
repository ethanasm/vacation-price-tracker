require('./_setup-rn-mocks.cjs');

// settings-cog imports expo-router, which the shared setup doesn't stub.
const Module = require('module');
const EXPO_ROUTER_STUB = require.resolve('./_expo-router-stub.cjs');
const prevResolve = Module._resolveFilename;
Module._resolveFilename = function patched(request, ...rest) {
  if (request === 'expo-router') return EXPO_ROUTER_STUB;
  return prevResolve.call(this, request, ...rest);
};

const { describe, it, mock, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const TestRenderer = require('react-test-renderer');

const { ThemeProvider, lightTokens, darkTokens } = require('../../lib/theme/index.tsx');
const { SignBand } = require('../aurora/sign-band.tsx');
const { Pictogram, pictogramColors } = require('../aurora/pictogram.tsx');
const { SettingsCog } = require('../aurora/settings-cog.tsx');
const { pushed } = require('./_expo-router-stub.cjs');
const RN = require('react-native');
const lucide = require('lucide-react-native');

function render(node) {
  let r;
  TestRenderer.act(() => {
    r = TestRenderer.create(React.createElement(ThemeProvider, null, node));
  });
  return r;
}
function texts(r) {
  return r.root.findAllByType('rn-text').map((n) => n.props.children);
}
function flat(style) {
  return RN.StyleSheet.flatten(style);
}
function withDark(fn) {
  const prev = RN.useColorScheme;
  RN.useColorScheme = () => 'dark';
  try {
    fn();
  } finally {
    RN.useColorScheme = prev;
  }
}

describe('SignBand', () => {
  it('renders the title as a header on the sign colour', () => {
    const r = render(React.createElement(SignBand, { title: 'Your trips' }));
    const header = r.root.findAll((n) => n.type === 'rn-text' && n.props.accessibilityRole === 'header');
    assert.equal(header.length, 1);
    assert.equal(header[0].props.children, 'Your trips');
    const style = flat(header[0].props.style);
    assert.equal(style.fontSize, 32); // compact page title
    assert.equal(style.color, lightTokens.color.signInk);
    const band = r.root.findAll((n) => n.type === 'rn-view' && n.props.testID === 'sign-band')[0];
    assert.equal(flat(band.props.style).backgroundColor, lightTokens.color.sign);
  });

  it('renders kicker and subtitle when given', () => {
    const r = render(React.createElement(SignBand, { title: 'Edit trip', kicker: 'Hawaii', subtitle: 'Update settings' }));
    const t = texts(r);
    assert.ok(t.includes('Hawaii'));
    assert.ok(t.includes('Update settings'));
  });

  it('renders a labelled back button that fires onPress', () => {
    const onPress = mock.fn();
    const r = render(React.createElement(SignBand, { title: 'Settings', back: { label: 'Trips', onPress } }));
    const back = r.root.findAll((n) => n.type === 'rn-pressable' && n.props.testID === 'sign-band-back')[0];
    assert.equal(back.props.accessibilityRole, 'button');
    assert.equal(back.props.accessibilityLabel, 'Trips');
    assert.ok(texts(r).includes('Trips'));
    TestRenderer.act(() => back.props.onPress());
    assert.equal(onPress.mock.callCount(), 1);
  });

  it('renders actions', () => {
    const r = render(
      React.createElement(SignBand, {
        title: 'Trips',
        actions: React.createElement(RN.Text, { testID: 'refresh' }, 'Refresh'),
      }),
    );
    assert.ok(texts(r).includes('Refresh'));
  });

  it('omits back and the top row when neither back nor actions are given', () => {
    const r = render(React.createElement(SignBand, { title: 'Trips' }));
    assert.equal(r.root.findAllByType('rn-pressable').length, 0);
    assert.deepEqual(texts(r), ['Trips']);
  });

  it('keeps the sign colours in dark', () => {
    withDark(() => {
      const r = render(React.createElement(SignBand, { title: 'Trips' }));
      const band = r.root.findAll((n) => n.type === 'rn-view' && n.props.testID === 'sign-band')[0];
      assert.equal(flat(band.props.style).backgroundColor, darkTokens.color.sign);
      const header = r.root.findAll((n) => n.type === 'rn-text' && n.props.accessibilityRole === 'header')[0];
      assert.equal(flat(header.props.style).color, '#1B1D21');
    });
  });
});

describe('SettingsCog', () => {
  beforeEach(() => {
    pushed.length = 0;
  });

  it('is a labelled "Settings" button with the settings-cog testID', () => {
    const r = render(React.createElement(SettingsCog));
    const btn = r.root.findAllByType('rn-pressable')[0];
    assert.equal(btn.props.testID, 'settings-cog');
    assert.equal(btn.props.accessibilityRole, 'button');
    assert.equal(btn.props.accessibilityLabel, 'Settings');
    assert.ok(texts(r).includes('Settings'));
    assert.equal(r.root.findAllByType('rn-icon')[0].props.name, 'Settings');
    const style = flat(btn.props.style({ pressed: false }));
    assert.equal(style.minHeight, 44);
    assert.equal(style.borderWidth, 2);
    assert.equal(style.borderColor, lightTokens.color.ink);
  });

  it('pushes /settings', () => {
    const r = render(React.createElement(SettingsCog));
    TestRenderer.act(() => r.root.findAllByType('rn-pressable')[0].props.onPress());
    assert.deepEqual(pushed, ['/settings']);
  });

  it('uses sign ink on the sign band in dark', () => {
    withDark(() => {
      const plain = render(React.createElement(SettingsCog));
      const plainStyle = flat(plain.root.findAllByType('rn-pressable')[0].props.style({ pressed: false }));
      assert.equal(plainStyle.borderColor, darkTokens.color.ink);
      const r = render(React.createElement(SignBand, { title: 'Trips', actions: React.createElement(SettingsCog) }));
      const btn = r.root.findAll((n) => n.type === 'rn-pressable' && n.props.testID === 'settings-cog')[0];
      assert.equal(flat(btn.props.style({ pressed: false })).borderColor, darkTokens.color.signInk);
    });
  });
});

describe('Pictogram', () => {
  const tones = ['sign', 'go', 'hold', 'stop', 'mute'];

  it('maps each tone to the wf.css tile colours', () => {
    const c = lightTokens.color;
    assert.deepEqual(pictogramColors(c, 'sign'), { bg: c.primary, fg: c.onPrimary });
    assert.deepEqual(pictogramColors(c, 'go'), { bg: c.go, fg: c.onStatus });
    assert.deepEqual(pictogramColors(c, 'hold'), { bg: c.hold, fg: c.onStatus });
    assert.deepEqual(pictogramColors(c, 'stop'), { bg: c.stop, fg: c.onStatus });
    assert.deepEqual(pictogramColors(c, 'mute'), { bg: c.soft, fg: c.ink });
    const d = darkTokens.color;
    assert.deepEqual(pictogramColors(d, 'sign'), { bg: '#FFCE00', fg: '#1B1D21' });
    assert.deepEqual(pictogramColors(d, 'sign', true), { bg: '#1B1D21', fg: '#FFCE00' });
  });

  for (const tone of tones) {
    it(`renders the ${tone} tile`, () => {
      const r = render(React.createElement(Pictogram, { icon: lucide.Plane, tone }));
      const tile = r.root.findAllByType('rn-view')[0];
      const style = flat(tile.props.style);
      const expected = pictogramColors(lightTokens.color, tone);
      assert.equal(style.backgroundColor, expected.bg);
      assert.equal(style.width, 44);
      assert.equal(style.borderRadius, 6);
      const icon = r.root.findAllByType('rn-icon')[0];
      assert.equal(icon.props.name, 'Plane');
      assert.equal(icon.props.color, expected.fg);
    });
  }

  it('defaults to the sign tone and supports the small size', () => {
    const r = render(React.createElement(Pictogram, { icon: lucide.Plane, size: 'sm' }));
    const style = flat(r.root.findAllByType('rn-view')[0].props.style);
    assert.equal(style.width, 36);
    assert.equal(style.height, 36);
    assert.equal(style.backgroundColor, lightTokens.color.primary);
  });
});
