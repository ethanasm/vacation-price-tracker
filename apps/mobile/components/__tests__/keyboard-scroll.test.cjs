/** Typing boxes and their buttons stay above the keyboard. */
const { beforeEach, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');
const { React } = require('./_setup-rn-mocks.cjs');
const TestRenderer = require('react-test-renderer');
const RN = require('react-native');
const { KeepAboveKeyboard, KeyboardScrollView, useSheetTop } = require('../keyboard-scroll');

const h = React.createElement;
const layout = (height) => ({ nativeEvent: { layout: { height } } });
const at = (y, height) => ({ measureInWindow: (done) => done(0, y, 390, height) });
let keyboard;
let listeners;
let scrolls;

RN.Keyboard.addListener = (event, listener) => {
  const heard = (listeners[event] ??= new Set());
  heard.add(listener);
  return { remove: () => heard.delete(listener) };
};
RN.Keyboard.isVisible = () => keyboard !== null;
RN.Keyboard.metrics = () => keyboard ?? undefined;

/** A box of 200 points at 400, in a page scrolled by 300. */
const nodes = {
  'rn-scrollview': { ...at(130, 700), getInnerViewRef: () => at(-170, 2000), scrollTo: (to) => scrolls.push(to) },
  'rn-view': at(400, 200),
};
function render(props) {
  let tree;
  TestRenderer.act(() => {
    tree = TestRenderer.create(h(KeyboardScrollView, props, h(KeepAboveKeyboard, null, h(RN.TextInput))), {
      createNodeMock: (element) => nodes[element.type] ?? null,
    });
  });
  return tree;
}
const box = (tree) => tree.root.findByType('rn-view').props;
function openKeyboard() {
  keyboard = { screenY: 540, height: 304 };
  emit('keyboardDidShow', { endCoordinates: keyboard });
}
function emit(event, payload) {
  TestRenderer.act(() => listeners[event]?.forEach((listener) => listener(payload)));
}

beforeEach(() => {
  keyboard = null;
  listeners = {};
  scrolls = [];
  RN.Platform.OS = 'ios';
});

describe('KeyboardScrollView', () => {
  it('makes room for the keyboard and lets a tap reach a button', () => {
    const { props } = render().root.findByType('rn-scrollview');
    assert.equal(props.automaticallyAdjustKeyboardInsets, true);
    assert.equal(props.keyboardShouldPersistTaps, 'handled');
  });

  it('brings the focused box and its button above the keyboard', () => {
    box(render()).onFocus();
    openKeyboard();
    assert.deepEqual(scrolls, [{ y: 372, animated: true }]);
  });

  it('brings the box above what stands under the scroll view, when that is higher than the keyboard', () => {
    const page = nodes['rn-scrollview'];
    nodes['rn-scrollview'] = { ...page, ...at(130, 350) };
    try {
      box(render()).onFocus();
      openKeyboard();
      assert.deepEqual(scrolls, [{ y: 432, animated: true }]);
    } finally {
      nodes['rn-scrollview'] = page;
    }
  });

  it('counts how far down the display a sheet starts', () => {
    box(render({ sheetTop: 60 })).onFocus();
    openKeyboard();
    assert.deepEqual(scrolls, [{ y: 432, animated: true }]);
  });

  it('scrolls again when matches appear under the box, or another box is tapped', () => {
    const tree = render();
    box(tree).onFocus();
    assert.equal(scrolls.length, 0, 'the keyboard is not up yet');
    openKeyboard();
    box(tree).onLayout(layout(200));
    box(tree).onFocus();
    assert.equal(scrolls.length, 3);
    box(tree).onLayout(layout(200));
    assert.equal(scrolls.length, 3, 'only moved');
  });

  it('scrolls once for a box inside a group, by the group', () => {
    let tree;
    TestRenderer.act(() => {
      tree = TestRenderer.create(
        h(KeyboardScrollView, null, h(KeepAboveKeyboard, { testID: 'group' }, h(KeepAboveKeyboard, { testID: 'field' }))),
        { createNodeMock: (el) => (el.props.testID === 'field' ? at(400, 50) : nodes[el.type]) },
      );
    });
    keyboard = { screenY: 440, height: 404 };
    for (const view of tree.root.findAllByType('rn-view')) view.props.onFocus();
    assert.deepEqual(scrolls, [{ y: 300 + 172, animated: true }]);
  });

  it('leaves the page alone for a box nobody is typing in', () => {
    const tree = render();
    openKeyboard();
    box(tree).onFocus();
    box(tree).onBlur();
    scrolls.length = 0;
    box(tree).onLayout(layout(200));
    assert.deepEqual(scrolls, []);
  });

  it('on Android adds the room itself, and scrolls again once it is there', () => {
    RN.Platform.OS = 'android';
    const tree = render({ contentContainerStyle: { flexDirection: 'row', paddingVertical: 20 } });
    const bottom = () => {
      const { paddingBottom, paddingVertical } = Object.assign({}, ...tree.root.findByType('rn-scrollview').props.contentContainerStyle);
      return paddingBottom ?? paddingVertical;
    };
    box(tree).onFocus();
    openKeyboard();
    assert.equal(bottom(), 324);
    assert.deepEqual(scrolls, [{ y: 372, animated: true }, { y: 372, animated: true }]);
    keyboard = null;
    emit('keyboardDidHide');
    assert.equal(bottom(), 20);
    assert.equal(scrolls.length, 2);
  });

  it('adds no room on Android where the screen opts out', () => {
    RN.Platform.OS = 'android';
    const tree = render({ automaticallyAdjustKeyboardInsets: false });
    openKeyboard();
    const { props } = tree.root.findByType('rn-scrollview');
    assert.equal(props.automaticallyAdjustKeyboardInsets, false);
    assert.deepEqual(props.contentContainerStyle, [undefined, null]);
  });
});

it('works out how far down the display a sheet starts, on iPhone only', () => {
  for (const [os, sheetTop] of [['ios', 62], ['android', 0]]) {
    RN.Platform.OS = os;
    let sheet;
    const Screen = () => ((sheet = useSheetTop()), null);
    TestRenderer.act(() => void TestRenderer.create(h(Screen)));
    assert.equal(sheet.sheetTop, 0, 'not laid out yet');
    TestRenderer.act(() => sheet.onLayout(layout(812 - 62)));
    assert.equal(sheet.sheetTop, sheetTop);
  }
});

it('every screen with a typing box scrolls with KeyboardScrollView', () => {
  // eslint-disable-next-line no-undef
  const root = path.resolve(__dirname, '../..');
  const plain = readdirSync(path.join(root, 'app'), { recursive: true })
    .filter((f) => f.endsWith('.tsx'))
    .filter((f) => {
      const source = readFileSync(path.join(root, 'app', f), 'utf8');
      return /<(FormField|TextInput|AirportField|AirlineField|FlightFiltersFields|PriceAlertCard|AlertLine|ReviewSignInForm)\b/.test(source)
        && /<(Animated\.)?ScrollView\b/.test(source);
    });
  assert.deepEqual(plain, []);
});
