import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseInline, parseMarkdown } from '../chat-markdown';

const plain = (spans: { text: string }[]): string => spans.map((s) => s.text).join('');

test('parses the table the assistant wrote for a trip', () => {
  const [intro, table, outro] = parseMarkdown(
    "Here's your trip:\n\n| Leg | From → To | Date |\n|-----|:---------:|------|\n| 1 | **SFO → BER** | 2027-08-20 |\n| 2 | MUC → SFO |\n\nDone.",
  );
  assert.equal(intro.type, 'paragraph');
  assert.ok(table.type === 'table');
  assert.deepEqual(table.header.map(plain), ['Leg', 'From → To', 'Date']);
  assert.deepEqual(table.rows.map((r) => r.map(plain)), [['1', 'SFO → BER', '2027-08-20'], ['2', 'MUC → SFO', '']]);
  assert.deepEqual(table.rows[0][1], [{ text: 'SFO → BER', bold: true }]);
  assert.ok(outro.type === 'paragraph' && plain(outro.spans) === 'Done.');
});

test('a table directly under text, with an escaped pipe and no outer pipes', () => {
  const blocks = parseMarkdown('Prices\na \\| b | c\n--- | ---\n1 | 2');
  assert.deepEqual(blocks.map((b) => b.type), ['paragraph', 'table']);
  assert.ok(blocks[1].type === 'table' && plain(blocks[1].header[0]) === 'a | b');
});

test('pipes and dashes that are not a table stay text', () => {
  for (const text of ['a | b', 'a | b\nc | d', 'one | two\n---']) {
    assert.ok(parseMarkdown(text).every((b) => b.type === 'paragraph'), text);
  }
});

test('parses headings, lists, rules and code', () => {
  const blocks = parseMarkdown('## Trips\n- **Hawaii**\n  - nested\n1. first\n---\n```\nx = 1\n```\nend');
  assert.deepEqual(blocks, [
    { type: 'heading', spans: [{ text: 'Trips' }] },
    { type: 'item', marker: '•', depth: 0, spans: [{ text: 'Hawaii', bold: true }] },
    { type: 'item', marker: '•', depth: 1, spans: [{ text: 'nested' }] },
    { type: 'item', marker: '1.', depth: 0, spans: [{ text: 'first' }] },
    { type: 'code', text: 'x = 1' },
    { type: 'paragraph', spans: [{ text: 'end' }] },
  ]);
});

test('keeps line breaks inside a paragraph', () => {
  assert.deepEqual(parseMarkdown('one\r\ntwo\n\nthree').map((b) => (b.type === 'paragraph' ? plain(b.spans) : b.type)), [
    'one\ntwo',
    'three',
  ]);
});

test('styles inline text, nested included', () => {
  assert.deepEqual(parseInline('a **b *c*** `d` _e_ __f__ [g](https://x.test/h)'), [
    { text: 'a ' },
    { text: 'b ', bold: true },
    { text: 'c', bold: true, italic: true },
    { text: ' ' },
    { text: 'd', code: true },
    { text: ' ' },
    { text: 'e', italic: true },
    { text: ' ' },
    { text: 'f', bold: true },
    { text: ' ' },
    { text: 'g', href: 'https://x.test/h' },
  ]);
});

test('leaves alone what is not markup', () => {
  for (const text of ['2 * 3 * 4', 'create_trip_now', '~$500 to ~$700', 'half **streamed', '[x](javascript:alert(1))']) {
    assert.deepEqual(parseInline(text), [{ text }], text);
  }
  assert.deepEqual(parseInline('\\$5 \\*not bold\\*'), [{ text: '$5 *not bold*' }]);
  assert.deepEqual(parseMarkdown(''), []);
});

test('a long run of markers parses quickly', () => {
  const started = Date.now();
  parseMarkdown('*'.repeat(5000) + '[a'.repeat(2000) + '| '.repeat(2000));
  assert.ok(Date.now() - started < 1000);
});
