require('./_setup-rn-mocks.cjs');

const { it } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const TestRenderer = require('react-test-renderer');
const RN = require('react-native');

const { ThemeProvider } = require('../../lib/theme/index.tsx');
const { ChatBubble } = require('../aurora/chat-bubble.tsx');

function render(props) {
  let r;
  TestRenderer.act(() => {
    r = TestRenderer.create(React.createElement(ThemeProvider, null, React.createElement(ChatBubble, props)));
  });
  return r;
}
const texts = (r) => r.root.findAllByType('rn-text').map((n) => [].concat(n.props.children).join(''));

it('draws a table by column, with no pipes left', () => {
  const r = render({ role: 'assistant', text: 'Flights:\n\n| Leg | Route |\n|---|---|\n| 1 | SFO → BER |\n| 2 | MUC → SFO |' });
  assert.deepEqual(texts(r), ['Flights:', 'Leg', '1', '2', 'Route', 'SFO → BER', 'MUC → SFO']);
  const label = (text) => r.root.findAllByType('rn-text').find((n) => [].concat(n.props.children).join('') === text).props.accessibilityLabel;
  assert.equal(label('MUC → SFO'), '2, Route: MUC → SFO');
  assert.equal(label('Route'), undefined);
  assert.equal(r.root.findAll((n) => n.type === 'rn-scrollview' && n.props.testID === 'chat-table').length, 1);
});

it('draws headings, lists, bold and code in an assistant reply', () => {
  const r = render({ role: 'assistant', text: '# Trips\n- **Hawaii** via `SFO`\n```\ncode\n```' });
  const t = texts(r);
  for (const text of ['Trips', '•', 'Hawaii', 'SFO', 'code']) assert.ok(t.includes(text), text);
  assert.ok(!t.join('').includes('**'));
});

it('opens a link in the browser', () => {
  const opened = [];
  RN.Linking = { openURL: async (url) => { opened.push(url); } };
  const r = render({ role: 'assistant', text: 'See [the fare](https://example.test/f).' });
  const link = r.root.findAll((n) => n.type === 'rn-text' && n.props.accessibilityRole === 'link')[0];
  TestRenderer.act(() => link.props.onPress());
  assert.deepEqual(opened, ['https://example.test/f']);
});

it("shows the user's own message as typed", () => {
  assert.deepEqual(texts(render({ role: 'user', text: '**not** | bold' })), ['**not** | bold']);
});
