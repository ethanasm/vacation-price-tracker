// This script deletes database dumps on the prod host, so what it keeps is
// pinned here.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

const SCRIPT = path.join(import.meta.dirname, '..', 'prune-pre-migrate-backups.sh');
let dir;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'prune-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// A deploy's dump, named after its commit.
const dump = (letter, run = '') => `pre-migrate-${letter.repeat(40)}${run}.dump`;
const add = (name, minutesOld) => {
  const file = path.join(dir, name);
  writeFileSync(file, 'x');
  const at = Date.now() / 1000 - minutesOld * 60;
  utimesSync(file, at, at);
};
const run = (...args) => spawnSync('bash', [SCRIPT, ...args], { encoding: 'utf8' });

test('keeps the newest dumps by age, not by name', () => {
  add(dump('a'), 1);
  add(dump('f'), 30);
  add(dump('c', '-52896011629-1'), 5);
  assert.equal(run(dir, '2').status, 0);
  assert.deepEqual(readdirSync(dir).sort(), [dump('a'), dump('c', '-52896011629-1')]);
});

test('leaves every other file alone', () => {
  add(dump('a'), 1);
  add(dump('b'), 9);
  add('vpt-prod-20261228T083001Z.dump', 99);
  add('manual.dump', 99);
  add('pre-migrate-20261228T083001Z.dump', 99);
  add(`${dump('c')}.partial`, 99);
  assert.equal(run(dir, '1').status, 0);
  assert.deepEqual(readdirSync(dir).sort(), [
    'manual.dump',
    'pre-migrate-20261228T083001Z.dump',
    dump('a'),
    `${dump('c')}.partial`,
    'vpt-prod-20261228T083001Z.dump',
  ]);
});

test('does nothing when there are few enough dumps', () => {
  assert.equal(run(dir, '3').status, 0);
  add(dump('a'), 1);
  assert.equal(run(dir, '3').status, 0);
  assert.deepEqual(readdirSync(dir), [dump('a')]);
});

test('refuses a bad count without deleting anything', () => {
  add(dump('a'), 1);
  add(dump('b'), 2);
  for (const keep of ['0', '-1', 'ten', '', '1; true']) {
    assert.notEqual(run(dir, keep).status, 0, keep);
  }
  assert.equal(readdirSync(dir).length, 2);
});
