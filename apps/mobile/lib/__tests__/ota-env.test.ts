/** An over-the-air update must be built with the same variables as the app it replaces. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..', '..', '..', '..');

test('the OTA step sets every variable of the eas.json base profile, with the same value', () => {
  const eas = JSON.parse(readFileSync(join(root, 'apps/mobile/eas.json'), 'utf8'));
  const workflow = readFileSync(join(root, '.github/workflows/mobile-deploy.yml'), 'utf8');
  const step = workflow.slice(workflow.indexOf('- name: Push OTA update')).split('run: |')[0];
  const ota = Object.fromEntries([...step.matchAll(/^ +(EXPO_PUBLIC_\w+): (\S+)$/gm)].map(([, name, value]) => [name, value]));
  assert.deepEqual(ota, eas.build.base.env);
});
