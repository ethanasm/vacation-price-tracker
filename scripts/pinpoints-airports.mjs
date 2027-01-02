// Offline. Use an absolute path to a trusted Pinpoints checkout with the flight sender.
// pnpm --filter mobile exec tsx ../../scripts/pinpoints-airports.mjs /path/to/pinpoints
// Redirect stdout to JSON for the sender. A missing route here says nothing about fares.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { placeFor } from '../apps/mobile/components/compare/place.ts';
import { airports as mobile } from '../apps/mobile/lib/airports-data.ts';
import { searchAirports as searchMobile } from '../apps/mobile/lib/locations.ts';
import { readRoute as readMobile } from '../apps/mobile/lib/pinpoints.ts';
import { airports as web } from '../apps/web/src/data/airports.ts';
import { searchAirports as searchWeb } from '../apps/web/src/lib/airport-search.ts';
import { readRoute as readWeb } from '../apps/web/src/lib/pinpoints.ts';
import { placeForAirport } from '../apps/web/src/lib/trip-suggestions.ts';

assert(process.argv[2], 'Pass a trusted Pinpoints checkout');
const peer = (path) => pathToFileURL(resolve(process.argv[2], path));
const { packCommittedFlights } = await import(peer('tools/site/flights.ts'));
const { Net } = await import(peer('web/src/flights/net.ts'));
const { trackLink } = await import(peer('web/src/track/link.ts'));
const packed = packCommittedFlights();
assert(packed, 'Pinpoints could not pack committed flights');
const file = (name) => JSON.parse(packed.files.get(name));
const routes = file('routes.json');
const net = new Net(routes, file('airports.json'), file('near.json'));
const raw = JSON.parse(readFileSync(peer('data/flights.json'), 'utf8')).routes;
const rawCodes = new Set(raw.flatMap(([from, to]) => [from, to]));

assert.deepEqual(web, mobile, 'VPT airport lists differ');
const known = new Set(web.map(({ code }) => code));
assert.equal(known.size, web.length, 'Duplicate VPT airport code');
const missing = routes.codes.filter((code) => !known.has(code));
const typeaheadMisses = [];
const blocked = [];
let rejected = 0;
let pairs = 0;
for (const code of routes.codes) {
  const offered = (search) => search(code).some((airport) => airport.code === code);
  const found = offered(searchWeb);
  assert.equal(found, offered(searchMobile), `Typeahead differs for ${code}`);
  if (known.has(code) && !found) typeaheadMisses.push(code);

  // Net groups airlines by destination. Keep the two directions separate.
  const origin = net.spot(code);
  for (const { to } of net.destinations(origin)) {
    pairs++;
    const flight = { from: net.airports.get(code), to };
    const query = (source) => new URL(trackLink(source, flight)).searchParams;
    const website = readWeb(query('pinpoints'), placeForAirport);
    const app = readMobile(query('pinpoints_ios'), placeFor);
    for (const route of [website, app]) {
      assert.equal(route?.origin, known.has(code) ? code : undefined, `Origin of ${code}-${to.code}`);
      assert.equal(route?.dest, known.has(to.code) ? to.code : undefined, `Destination of ${code}-${to.code}`);
    }
    if (!website) rejected++;
    if (!website?.origin || !website.dest) blocked.push([code, to.code]);
  }
}
assert(pairs > 0, 'No packed routes');
console.log(JSON.stringify({
  version: packed.version,
  source: routes.source,
  license: routes.license,
  clientAirports: known.size,
  rawEndpoints: rawCodes.size,
  rawMissing: [...rawCodes].filter((code) => !known.has(code)).length,
  packedEndpoints: routes.codes.length,
  packedMissing: missing.length,
  directionalPairs: pairs,
  incompleteLinks: blocked.length,
  rejected,
  partial: blocked.length - rejected,
  typeaheadMisses,
  missing,
  blocked,
}, null, 2));
