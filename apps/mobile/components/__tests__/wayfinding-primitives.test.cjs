require('./_setup-rn-mocks.cjs');

const { describe, it, mock } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const TestRenderer = require('react-test-renderer');

const { ThemeProvider, lightTokens, darkTokens } = require('../../lib/theme/index.tsx');
const { Button, buttonColors } = require('../aurora/button.tsx');
const { GradientButton } = require('../aurora/gradient-button.tsx');
const { StatusChip, chipLook } = require('../aurora/status-chip.tsx');
const { SignBand, OnSignProvider } = require('../aurora/sign-band.tsx');
const { GlassSurface } = require('../aurora/glass-surface.tsx');
const { AuroraCard } = require('../aurora/aurora-card.tsx');
const { SegmentedControl } = require('../aurora/segmented-control.tsx');
const { ToggleRow } = require('../aurora/toggle-row.tsx');
const { CollapsibleSection } = require('../aurora/collapsible-section.tsx');
const { FormField } = require('../aurora/form-field.tsx');
const { SelectField } = require('../aurora/select-field.tsx');
const { DateField } = require('../aurora/date-field.tsx');
const RN = require('react-native');
const lucide = require('lucide-react-native');

const L = lightTokens.color;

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
function pressStyle(node, pressed = false) {
  const s = node.props.style;
  return flat(typeof s === 'function' ? s({ pressed }) : s);
}
function byTestId(r, testID) {
  const found = r.root.findAll((n) => typeof n.type === 'string' && n.props.testID === testID);
  assert.ok(found.length > 0, `no host element with testID ${testID}`);
  return found[0];
}
function button(r) {
  return r.root.findAllByType('rn-pressable')[0];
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

describe('Button', () => {
  for (const variant of ['primary', 'secondary', 'quiet', 'danger']) {
    it(`${variant}: renders its label as a 44-high button and fires onPress`, () => {
      const onPress = mock.fn();
      const r = render(React.createElement(Button, { label: 'Save', onPress, variant, testID: 'b' }));
      const btn = button(r);
      assert.equal(btn.props.accessibilityRole, 'button');
      assert.equal(btn.props.accessibilityLabel, 'Save');
      assert.equal(btn.props.testID, 'b');
      assert.ok(texts(r).includes('Save'));
      const style = pressStyle(btn);
      assert.ok(style.minHeight >= 44);
      assert.equal(style.borderWidth, 2);
      assert.equal(style.borderRadius, lightTokens.radius.control);
      assert.equal(style.shadowOpacity, undefined);
      const expected = buttonColors(L, variant);
      assert.equal(style.backgroundColor, expected.bg);
      assert.equal(style.borderColor, expected.border);
      TestRenderer.act(() => btn.props.onPress());
      assert.equal(onPress.mock.callCount(), 1);
    });
  }

  it('maps variants onto the Wayfinding colours', () => {
    assert.deepEqual(buttonColors(L, 'primary'), { bg: L.primary, border: L.primary, fg: L.onPrimary });
    assert.deepEqual(buttonColors(L, 'secondary'), { bg: 'transparent', border: L.ink, fg: L.ink });
    assert.deepEqual(buttonColors(L, 'quiet'), { bg: 'transparent', border: 'transparent', fg: L.ink });
    assert.deepEqual(buttonColors(L, 'danger'), { bg: 'transparent', border: L.stop, fg: L.stop });
  });

  it('defaults to primary', () => {
    const r = render(React.createElement(Button, { label: 'Go', onPress: () => {} }));
    assert.equal(pressStyle(button(r)).backgroundColor, L.primary);
    const label = r.root.findAllByType('rn-text')[0];
    assert.equal(flat(label.props.style).color, L.onPrimary);
  });

  it('renders the icon before the label in the text colour', () => {
    const r = render(
      React.createElement(Button, { label: 'Refresh', onPress: () => {}, variant: 'secondary', icon: lucide.RefreshCw }),
    );
    const icons = r.root.findAllByType('rn-icon');
    assert.equal(icons.length, 1);
    assert.equal(icons[0].props.name, 'RefreshCw');
    assert.equal(icons[0].props.color, L.ink);
  });

  it('disabled: blocks presses, dims, and reports the state', () => {
    const r = render(React.createElement(Button, { label: 'Save', onPress: () => {}, disabled: true }));
    const btn = button(r);
    assert.equal(btn.props.disabled, true);
    assert.equal(btn.props.accessibilityState.disabled, true);
    assert.ok(pressStyle(btn).opacity < 1);
  });

  it('loading: shows a spinner instead of the label and blocks presses', () => {
    const r = render(React.createElement(Button, { label: 'Save', onPress: () => {}, loading: true, icon: lucide.Check }));
    const btn = button(r);
    assert.equal(btn.props.disabled, true);
    assert.equal(btn.props.accessibilityState.busy, true);
    assert.equal(btn.props.accessibilityLabel, 'Save');
    assert.equal(r.root.findAllByType('rn-activityindicator').length, 1);
    assert.equal(r.root.findAllByType('rn-icon').length, 0);
    assert.ok(!texts(r).includes('Save'));
  });

  it('passes an explicit accessibilityLabel through', () => {
    const r = render(React.createElement(Button, { label: 'Go', onPress: () => {}, accessibilityLabel: 'Go now' }));
    assert.equal(button(r).props.accessibilityLabel, 'Go now');
  });

  it('reads on the sign band in dark (signInk, never a sign fill)', () => {
    withDark(() => {
      const r = render(
        React.createElement(SignBand, {
          title: 'Trip',
          actions: React.createElement(Button, { label: 'Refresh', onPress: () => {}, testID: 'b' }),
        }),
      );
      const style = pressStyle(byTestId(r, 'b'));
      assert.equal(style.backgroundColor, darkTokens.color.signInk);
      assert.notEqual(style.backgroundColor, darkTokens.color.sign);
    });
    const D = darkTokens.color;
    assert.equal(buttonColors(D, 'secondary', true).border, D.signInk);
    assert.equal(buttonColors(D, 'danger', true).fg, D.signInk);
    assert.equal(buttonColors(D, 'quiet', true).fg, D.signInk);
  });
});

describe('GradientButton (alias of Button)', () => {
  it('maps primary onto the Button primary look', () => {
    const r = render(React.createElement(GradientButton, { label: 'Create trip', onPress: () => {} }));
    const style = pressStyle(button(r));
    assert.equal(style.backgroundColor, L.primary);
    assert.ok(style.minHeight >= 44);
  });

  it('maps secondary onto the Button secondary look', () => {
    const r = render(React.createElement(GradientButton, { label: 'Cancel', onPress: () => {}, variant: 'secondary' }));
    const style = pressStyle(button(r));
    assert.equal(style.backgroundColor, 'transparent');
    assert.equal(style.borderColor, L.ink);
  });

  it('keeps testID and accessibilityLabel, and the loading/disabled props', () => {
    const r = render(
      React.createElement(GradientButton, {
        label: 'Save',
        onPress: () => {},
        testID: 'create-trip-submit',
        accessibilityLabel: 'Save trip',
        loading: true,
      }),
    );
    const btn = byTestId(r, 'create-trip-submit');
    assert.equal(btn.props.accessibilityLabel, 'Save trip');
    assert.equal(btn.props.disabled, true);
    assert.equal(r.root.findAllByType('rn-activityindicator').length, 1);
  });

  it('renders no gradient', () => {
    const r = render(React.createElement(GradientButton, { label: 'Go', onPress: () => {} }));
    assert.equal(r.root.findAll((n) => n.type === 'LinearGradient' || n.type === 'rn-lineargradient').length, 0);
  });
});

describe('StatusChip', () => {
  const WORDS = {
    low: 'Lowest yet',
    near: 'Near its low',
    above: 'Above usual',
    learn: 'Still learning',
    paused: 'Paused',
    expired: 'Expired',
    error: 'Error',
    stale: 'Stale',
    done: 'Bought',
  };
  for (const [kind, words] of Object.entries(WORDS)) {
    it(`kind ${kind} shows its words and a glyph`, () => {
      const r = render(React.createElement(StatusChip, { kind }));
      assert.ok(texts(r).includes(words));
      assert.equal(r.root.findAllByType('rn-icon').length, 1);
      const look = chipLook(L, kind);
      const chip = r.root.findAllByType('rn-view')[0];
      assert.equal(flat(chip.props.style).backgroundColor, look.bg);
    });
  }

  it('label overrides the kind words', () => {
    const r = render(React.createElement(StatusChip, { kind: 'done', label: 'Flights bought' }));
    assert.ok(texts(r).includes('Flights bought'));
  });

  it('draws filled and outlined looks per wf.css', () => {
    assert.deepEqual(chipLook(L, 'low'), { fg: L.onStatus, bg: L.go, outline: false });
    assert.deepEqual(chipLook(L, 'near'), { fg: L.go, bg: 'transparent', outline: true });
    assert.deepEqual(chipLook(L, 'above'), { fg: L.onStatus, bg: L.hold, outline: false });
    assert.deepEqual(chipLook(L, 'learn'), { fg: L.ink, bg: L.soft, outline: false });
    assert.deepEqual(chipLook(L, 'error'), { fg: L.onStatus, bg: L.stop, outline: false });
    assert.deepEqual(chipLook(L, 'stale'), { fg: L.hold, bg: 'transparent', outline: true });
  });

  for (const tone of ['active', 'paused', 'nonstop', 'stop', 'success', 'layover']) {
    it(`old tone ${tone} still renders its label, without a glyph`, () => {
      const r = render(React.createElement(StatusChip, { tone, label: 'LABEL' }));
      assert.ok(texts(r).includes('LABEL'));
      assert.equal(r.root.findAllByType('rn-icon').length, 0);
      const style = flat(r.root.findAllByType('rn-view')[0].props.style);
      assert.equal(style.borderRadius, lightTokens.radius.chip);
      assert.ok(style.minHeight >= 26);
    });
  }
});

describe('Restyled primitives', () => {
  it('AuroraCard is a flat panel', () => {
    const r = render(React.createElement(AuroraCard, { testID: 'card' }));
    const style = flat(byTestId(r, 'card').props.style);
    assert.equal(style.backgroundColor, L.surface);
    assert.equal(style.borderRadius, lightTokens.radius.panel);
    assert.equal(style.borderWidth, 2);
    assert.equal(style.borderColor, L.line);
    assert.equal(style.shadowOpacity, undefined);
  });

  it('SegmentedControl: ink outline, primary fill on the selected segment, 44 high', () => {
    const r = render(
      React.createElement(SegmentedControl, {
        options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }],
        value: 'b',
        onChange: () => {},
        testID: 'seg',
      }),
    );
    const track = flat(byTestId(r, 'seg').props.style);
    assert.equal(track.borderWidth, 2);
    assert.equal(track.borderColor, L.ink);
    const [a, b] = r.root.findAllByType('rn-pressable');
    assert.ok(flat(a.props.style).minHeight >= 44);
    assert.equal(flat(b.props.style).backgroundColor, L.primary);
    assert.equal(b.props.accessibilityState.checked, true);
    assert.equal(b.props.accessibilityRole, "radio");
  });

  it('ToggleRow keeps its testID and Switch label', () => {
    const r = render(
      React.createElement(ToggleRow, { title: 'Email', value: true, onValueChange: () => {}, testID: 'tr' }),
    );
    assert.ok(flat(byTestId(r, 'tr').props.style).minHeight >= 44);
    const sw = r.root.findAllByType('rn-switch')[0];
    assert.equal(sw.props.accessibilityLabel, 'Email');
    assert.equal(sw.props.trackColor.true, L.primary);
  });

  it('CollapsibleSection keeps its testID, Switch label and body gating', () => {
    const onToggle = mock.fn();
    const props = {
      title: 'Hotel',
      enabled: true,
      onEnabledChange: () => {},
      expanded: false,
      onToggleExpanded: onToggle,
      testID: 'cs',
      children: React.createElement(RN.Text, null, 'body'),
    };
    const r = render(React.createElement(CollapsibleSection, props));
    byTestId(r, 'cs');
    assert.equal(r.root.findAllByType('rn-switch')[0].props.accessibilityLabel, 'Enable Hotel');
    assert.ok(!texts(r).includes('body'));
    const header = r.root.findAllByType('rn-pressable')[0];
    assert.ok(flat(header.props.style).minHeight >= 44);
    TestRenderer.act(() => header.props.onPress());
    assert.equal(onToggle.mock.callCount(), 1);
    const open = render(React.createElement(CollapsibleSection, { ...props, expanded: true }));
    assert.ok(texts(open).includes('body'));
  });

  it('FormField keeps its testIDs and alert role; error turns the border stop', () => {
    const r = render(
      React.createElement(FormField, { label: 'Trip name', value: '', onChangeText: () => {}, testID: 'ff', error: 'Required' }),
    );
    const input = byTestId(r, 'ff');
    assert.equal(input.props.accessibilityLabel, 'Trip name');
    const style = flat(input.props.style);
    assert.equal(style.borderWidth, 2);
    assert.equal(style.borderColor, L.stop);
    assert.ok(style.minHeight >= 44);
    assert.equal(byTestId(r, 'ff-error').props.accessibilityRole, 'alert');
  });

  it('SelectField keeps its testIDs; the sheet sits on the scrim with an ink border', () => {
    const r = render(
      React.createElement(SelectField, {
        label: 'Adults',
        value: '1',
        options: [{ value: '1', label: '1 Adult' }],
        onChange: () => {},
        testID: 'sf',
      }),
    );
    byTestId(r, 'sf');
    byTestId(r, 'sf-option-1');
    assert.equal(byTestId(r, 'sf-backdrop').props.accessibilityLabel, 'Close Adults options');
    assert.equal(flat(byTestId(r, 'sf-backdrop').props.style).backgroundColor, L.scrim);
    const sheet = flat(byTestId(r, 'sf-options').props.style);
    assert.equal(sheet.borderColor, L.ink);
    assert.equal(sheet.borderTopLeftRadius, lightTokens.radius.sheet);
    assert.ok(pressStyle(byTestId(r, 'sf-option-1')).minHeight >= 44);
  });

  it('DateField keeps its testIDs; day cells are 44 high', () => {
    const r = render(
      React.createElement(DateField, {
        label: 'Depart',
        value: '2026-08-22',
        minDate: '2026-08-10',
        maxDate: '2026-09-10',
        onChange: () => {},
        testID: 'df',
      }),
    );
    for (const id of ['df', 'df-calendar', 'df-backdrop', 'df-prev-month', 'df-next-month', 'df-day-22']) byTestId(r, id);
    assert.equal(byTestId(r, 'df-backdrop').props.accessibilityLabel, 'Close Depart calendar');
    assert.equal(byTestId(r, 'df-prev-month').props.accessibilityLabel, 'Previous month');
    assert.ok(flat(byTestId(r, 'df-day-22').props.style).minHeight >= 44);
    assert.equal(flat(byTestId(r, 'df-day-22').props.style).backgroundColor, L.primary);
    assert.ok(flat(byTestId(r, 'df-next-month').props.style).height >= 44);
  });
});

describe('Phase 4 primitive additions', () => {
  it('SignBand back takes a contract testID and icon; the default testID stays', () => {
    const onPress = mock.fn();
    const r = render(
      React.createElement(SignBand, {
        title: 'Edit trip',
        back: { label: 'Close', onPress, testID: 'edit-trip-close', icon: lucide.X },
      }),
    );
    const back = byTestId(r, 'edit-trip-close');
    assert.equal(back.props.accessibilityLabel, 'Close');
    TestRenderer.act(() => back.props.onPress());
    assert.equal(onPress.mock.callCount(), 1);
    const plain = render(React.createElement(SignBand, { title: 'T', back: { label: 'Back', onPress() {} } }));
    byTestId(plain, 'sign-band-back');
  });

  it('SegmentedControl: per-option testIDs, radio roles, disabled, no onChange for the active option', () => {
    const onChange = mock.fn();
    const props = {
      options: [
        { value: 'kiwi', label: 'Kiwi', testID: 's-kiwi' },
        { value: 'skiplagged', label: 'Skiplagged', testID: 's-sk' },
      ],
      value: 'kiwi',
      onChange,
      testID: 'seg',
      accessibilityLabel: 'Flight provider',
    };
    const r = render(React.createElement(SegmentedControl, props));
    assert.equal(byTestId(r, 'seg').props.accessibilityRole, 'radiogroup');
    assert.equal(byTestId(r, 'seg').props.accessibilityLabel, 'Flight provider');
    const kiwi = byTestId(r, 's-kiwi');
    assert.equal(kiwi.props.accessibilityRole, 'radio');
    assert.equal(kiwi.props.accessibilityState.checked, true);
    TestRenderer.act(() => kiwi.props.onPress());
    assert.equal(onChange.mock.callCount(), 0);
    TestRenderer.act(() => byTestId(r, 's-sk').props.onPress());
    assert.equal(onChange.mock.calls[0].arguments[0], 'skiplagged');
    const off = render(React.createElement(SegmentedControl, { ...props, disabled: true }));
    assert.equal(byTestId(off, 's-sk').props.disabled, true);
    assert.equal(byTestId(off, 's-sk').props.accessibilityState.disabled, true);
  });

  it('StatusChip on the sign band takes the sign neutrals in dark', () => {
    withDark(() => {
      const r = render(React.createElement(OnSignProvider, null, React.createElement(StatusChip, { kind: 'paused' })));
      const style = flat(r.root.findAllByType('rn-view')[0].props.style);
      assert.equal(style.backgroundColor, darkTokens.color.signSoft);
      assert.equal(r.root.findAllByType('rn-text')[0].props.style.color, darkTokens.color.signInk);
      const off = render(React.createElement(StatusChip, { kind: 'paused' }));
      assert.equal(flat(off.root.findAllByType('rn-view')[0].props.style).backgroundColor, darkTokens.color.soft);
    });
  });

  it('paper is white in both schemes', () => {
    assert.equal(lightTokens.color.paper, '#FFFFFF');
    assert.equal(darkTokens.color.paper, '#FFFFFF');
  });

  it('GlassSurface falls back to the solid surface and passes view props through', () => {
    const r = render(React.createElement(GlassSurface, { testID: 'g', accessibilityViewIsModal: true, style: { borderWidth: 2 } }));
    const g = byTestId(r, 'g');
    assert.equal(g.props.accessibilityViewIsModal, true);
    assert.equal(flat(g.props.style).backgroundColor, L.surface);
    assert.equal(flat(g.props.style).borderWidth, 2);
  });
});
