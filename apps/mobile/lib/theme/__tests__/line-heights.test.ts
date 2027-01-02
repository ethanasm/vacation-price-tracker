/**
 * No text style in the app may have a line too short for its letters: iOS cuts
 * the tops off, and neither the browser build nor Android shows it. Large text
 * takes its line from `displayLineHeight`; any other line height is a number
 * beside its font size, so that this test can compare the two. It can't see a
 * font size given inline over a style that has its own line height.
 */
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

/** Overpass's dollar sign needs a line of 1.17 times the font size (see `displayLineHeight`). */
const TIGHTEST = 1.168;

/** The style object around `index`, from its opening brace to its closing one. */
function objectAround(source: string, index: number): string {
  let start = index;
  for (let depth = 0; start > 0; start--) {
    if (source[start] === '}') depth++;
    if (source[start] === '{' && depth-- === 0) break;
  }
  let end = index;
  for (let depth = 0; end < source.length; end++) {
    if (source[end] === '{') depth++;
    if (source[end] === '}' && depth-- === 0) break;
  }
  return source.slice(start, end + 1);
}

const numbers = (value: string | undefined): number[] => (value?.match(/\b\d+(?:\.\d+)?\b/g) ?? []).map(Number);

/** Every `lineHeight` that is too short, or that can't be compared with a font size. */
function badLines(source: string): string[] {
  const constants = new Map([...source.matchAll(/^const (\w+) = (\d+(?:\.\d+)?);/gm)].map((m) => [m[1], m[2]]));
  return [...source.matchAll(/\blineHeight:\s*([^,}\n]+)/g)].flatMap((match) => {
    const value = match[1].trim();
    const size = objectAround(source, match.index).match(/\bfontSize:\s*([^,}\n]+)/)?.[1].trim();
    const sizedFor = value.match(/^(?:Math\.max\()?displayLineHeight\((.+)\)$/)?.[1];
    if (sizedFor !== undefined && sizedFor === size) return [];
    const lines = numbers(constants.get(value) ?? value);
    const sizes = numbers(size);
    const fits = lines.length > 0 && lines.length === sizes.length && lines.every((line, i) => line >= sizes[i] * TIGHTEST);
    return fits ? [] : [`line ${source.slice(0, match.index).split('\n').length}: ${match[0]}`];
  });
}

it('finds a short line, and one it cannot compare', () => {
  assert.deepEqual(badLines('a: { fontSize: 24, lineHeight: 27 },'), ['line 1: lineHeight: 27 ']);
  assert.deepEqual(badLines('a: { fontSize: small ? 13 : 15, lineHeight: small ? 18 : 16 }').length, 1);
  assert.deepEqual(badLines('a: { lineHeight: 28 }').length, 1);
  assert.deepEqual(badLines('a: { fontSize: 24, lineHeight: size }').length, 1);
  assert.deepEqual(badLines('const LINE = 16;\na: { fontSize: 12, lineHeight: LINE }'), []);
  assert.deepEqual(badLines('a: { fontSize: size, lineHeight: displayLineHeight(size) }'), []);
  assert.deepEqual(badLines('a: { fontSize: size, lineHeight: displayLineHeight(12) }').length, 1);
  assert.deepEqual(badLines('a: { fontSize: size, lineHeight: Math.max(displayLineHeight(size), size * 2) }'), []);
});

it('gives every text style a line its letters fit in', () => {
  const root = path.resolve(__dirname, '../../..');
  const files = ['app', 'components', 'lib'].flatMap((dir) =>
    readdirSync(path.join(root, dir), { recursive: true, encoding: 'utf8' }).map((name) => path.join(dir, name)),
  );
  const sources = files.filter((name) => /\.tsx?$/.test(name) && !name.includes('__tests__'));
  const bad = sources.flatMap((name) => badLines(readFileSync(path.join(root, name), 'utf8')).map((line) => `${name} ${line}`));
  assert.ok(sources.length > 100);
  assert.deepEqual(bad, []);
});
