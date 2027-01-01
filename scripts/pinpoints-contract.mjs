// Offline only, Node 24+. Pass a trusted Pinpoints checkout since this imports its source.
// node scripts/pinpoints-contract.mjs ../pinpoints
// Also run uv run pytest apps/api/tests/test_pinpoints_contract.py for the VPT side.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { airports as web } from '../apps/web/src/data/airports.ts';
import { airports as mobile } from '../apps/mobile/lib/airports-data.ts';

assert(process.argv[2], 'Pass the path to a trusted Pinpoints checkout');
const peer = (path) => pathToFileURL(resolve(process.argv[2], path));
const json = (url) => JSON.parse(readFileSync(url, 'utf8'));
const contract = json(new URL('../apps/api/tests/fixtures/pinpoints/contract.json', import.meta.url));
assert.deepEqual(json(peer('web/e2e/atlas/contract.json')), contract, 'Pinpoints and VPT fixtures differ');
assert.equal(contract.version, 1);
assert.equal(contract.link, 'https://vacation-price-tracker.ethanasm.me/trips/new');
assert.equal(new Set(contract.links.map(({ query }) => query)).size, 15);

const { readFlights } = await import(peer('web/src/flights/view.ts'));
const { CHAINS } = await import(peer('shared/chains.ts'));
const { makeServer } = await import(peer('mobile/src/pay/server.ts'));
const { isOpen, readMemory } = await import(peer('mobile/src/pay/pass.ts'));

// Check the written examples independently until both products have link adapters.
// This covers only v1's inputs. A known airport is more restrictive than three letters.
for (const { query, draft, case: label } of contract.links) {
  const url = new URL(contract.link + '?' + query);
  assert(Buffer.byteLength(url.href) <= 2048, label);
  const q = Object.fromEntries(url.searchParams);
  assert.equal(url.searchParams.size, Object.keys(q).length, label);
  assert(['pinpoints', 'pinpoints_ios'].includes(q.from), label);
  const expected = { source: q.from, type: q.type ?? 'roundtrip' };
  assert(['roundtrip', 'oneway'].includes(expected.type), label);
  for (const field of ['origin', 'dest']) {
    if (!q[field]) continue;
    const airport = web.find(({ code }) => code === q[field]);
    assert.deepEqual(mobile.find(({ code }) => code === q[field]), airport, label);
    if (airport) expected[field] = airport.code;
  }
  if (q.nonstop === '1') expected.nonstop = true;
  if (/^[A-Z0-9]{2}$/.test(q.airline ?? '')) expected.airline = q.airline;
  if (['STAR_ALLIANCE', 'ONEWORLD', 'SKYTEAM'].includes(q.alliance)) expected.alliance = q.alliance;
  assert(!(expected.airline && expected.alliance), label);
  if (/^(0[1-9]|1[0-2])$/.test(q.month ?? '')) expected.month = Number(q.month);
  for (const field of ['name', 'hotel_city', 'hotel_name', 'hotel_program']) {
    if (q[field] && q[field].length <= (field === 'name' ? 100 : 120)) expected[field] = q[field];
  }
  if (expected.hotel_program) assert(CHAINS.some(({ id }) => id === expected.hotel_program), label);
  if (q.return_to) {
    const back = new URL(q.return_to);
    if (back.origin === 'https://pinpoints.ethanasm.me' && !back.username && !back.password) {
      expected.return_to = back.href;
      assert.equal(readFlights(back.search).from, draft.origin, label);
    }
  }
  assert.deepEqual(draft, expected, label);
}

// Stand in for the Worker only. Exercise the mobile HTTP decoder, persisted
// account and access decision together, including a cold start at expiry.
let decisions = 0;
for (const { answer, open, case: label } of contract.access) {
  const server = makeServer('', async () => Response.json({
    id: 'fixture', subscriptions: [], access: answer.active, bundledUntil: answer.access_until,
  }), () => answer.checked_at);
  const account = await server.account('fixture');
  assert(account, label);
  for (const [at, allowed] of open) {
    const memory = readMemory(JSON.stringify({ apple: null, account }));
    assert.equal(isOpen(memory, at), allowed, label + ' at ' + at);
    decisions++;
  }
}
assert.equal(decisions, 7);
console.log('v1 fixtures match. 15 draft examples and 7 mobile access decisions passed.');
