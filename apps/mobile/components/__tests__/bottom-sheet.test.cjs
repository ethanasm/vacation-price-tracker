/** The shell behind every bottom card: the scrim stays put, only the card slides. */
const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');
const { React } = require('./_setup-rn-mocks.cjs');
const TestRenderer = require('react-test-renderer');
const { Animated, StyleSheet, Text } = require('react-native');
const { BottomSheet } = require('../aurora/bottom-sheet');

const layout = (height) => ({ nativeEvent: { layout: { x: 0, y: 0, width: 375, height } } });

function render(props = {}) {
  let tree;
  TestRenderer.act(() => {
    tree = TestRenderer.create(
      React.createElement(
        BottomSheet,
        { open: true, onClose() {}, closeLabel: 'Close', backdropTestID: 'backdrop', ...props },
        React.createElement(Text, null, 'card'),
      ),
    );
  });
  return tree.root;
}

const host = (root, type) => root.find((n) => n.type === type);
const translateY = (node) => StyleSheet.flatten(node.props.style).transform?.[0].translateY.value;

describe('BottomSheet', () => {
  beforeEach(() => {
    Animated.started.length = 0;
  });

  it('fades the modal and keeps the scrim out of the part that slides', () => {
    const root = render();
    assert.equal(host(root, 'rn-modal').props.animationType, 'fade');
    const slot = host(root, 'rn-animated-view');
    assert.equal(slot.findAll((n) => n.props.testID === 'backdrop').length, 0);
    assert.equal(slot.findAll((n) => n.type === 'rn-text').length, 1);
  });

  it('slides the card up by its own height, once', () => {
    const slot = host(render(), 'rn-animated-view');
    assert.equal(translateY(slot), 812, 'off screen until measured');
    TestRenderer.act(() => slot.props.onLayout(layout(300)));
    TestRenderer.act(() => slot.props.onLayout(layout(420)));
    assert.deepEqual(
      Animated.started.map(({ from, toValue }) => ({ from, toValue })),
      [{ from: 300, toValue: 0 }],
    );
  });

  it('does not slide when centered', () => {
    assert.equal(translateY(host(render({ centered: true }), 'rn-animated-view')), undefined);
  });

  it('keeps the bottom of a card taller than the screen in view', () => {
    const justify = (props) => StyleSheet.flatten(host(render(props), 'rn-animated-view').props.style).justifyContent;
    assert.equal(justify({}), 'flex-end');
    assert.equal(justify({ centered: true }), 'center');
  });

  it('closes from the scrim and from the back button', () => {
    let closed = 0;
    const root = render({ onClose: () => (closed += 1) });
    root.find((n) => n.type === 'rn-pressable' && n.props.testID === 'backdrop').props.onPress();
    host(root, 'rn-modal').props.onRequestClose();
    assert.equal(closed, 2);
  });
});

it('no screen or component opens a sliding Modal, which would move its scrim too', () => {
  // eslint-disable-next-line no-undef
  const root = path.resolve(__dirname, '../..');
  const sliding = ['app', 'components']
    .flatMap((dir) => readdirSync(path.join(root, dir), { recursive: true }).map((f) => path.join(dir, f)))
    .filter((f) => f.endsWith('.tsx'))
    .filter((f) => /animationType=(?:"slide"|\{[^}]*slide)/.test(readFileSync(path.join(root, f), 'utf8').replace(/^\s*(\*|\/\/).*$/gm, '')));
  assert.deepEqual(sliding, []);
});
