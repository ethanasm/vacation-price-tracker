import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { toolLabel } from '../tool-labels';

const ROOT = path.resolve(__dirname, '../../../..');

test('every tool the assistant has gets plain words', () => {
  const schemas = readFileSync(path.join(ROOT, 'apps/api/app/schemas/mcp.py'), 'utf8');
  const names = [...schemas.matchAll(/^ {4}name="(\w+)"/gm)].map((match) => match[1]);
  assert.ok(names.length >= 11);
  for (const name of names) assert.notEqual(toolLabel(name), 'Working on it', name);
});

test('a tool with no words of its own never shows its raw name', () => {
  assert.equal(toolLabel('brand_new_tool'), 'Working on it');
  assert.equal(toolLabel(undefined), 'Working on it');
});

test('web says the same', () => {
  const labels = (file: string): string[] =>
    [...readFileSync(path.join(ROOT, file), 'utf8').matchAll(/\[["'](\w+)["'], ["'](.+)["']\]/g)].map(
      (match) => `${match[1]}: ${match[2]}`,
    );
  const mobile = labels('apps/mobile/lib/tool-labels.ts');
  assert.ok(mobile.length >= 11);
  assert.deepEqual(labels('apps/web/src/lib/tool-labels.ts'), mobile);
});
