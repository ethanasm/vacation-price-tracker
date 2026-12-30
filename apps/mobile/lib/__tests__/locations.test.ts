import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { findAirportByCode, searchAirports } from '../locations';
import { airports } from '../airports-data';
import { BUSIEST_AIRPORTS, COUNTRY_NAMES, PLACES } from '../places-data';

const FIRST: [string, string[]][] = [
  ['Hawaii', ['HNL', 'OGG', 'KOA', 'LIH']],
  ['maui', ['OGG']],
  ['NYC', ['JFK', 'EWR', 'LGA']],
  ['new york', ['JFK', 'LGA', 'EWR']],
  ['london', ['LHR', 'LGW']],
  ['san', ['SAN', 'SFO']],
  ['japan', ['HND', 'NRT']],
  ['zurich', ['ZRH']],
  ['St. Lucia', ['UVF', 'SLU']],
  ['portland', ['PDX', 'PWM']],
  ['uk', ['LHR']],
  ['og', ['OGG']],
  ['sydney', ['SYD']],
  ['manchester', ['MAN', 'MHT']],
  ['athens', ['ATH']],
  ['florence', ['FLR']],
  ['naples', ['NAP']],
  ['bucharest', ['OTP']],
  ['dallas', ['DFW', 'DAL']],
  ['hobart', ['HBA']],
  ['san jose', ['SJC', 'SJO']],
  ['mexico city', ['MEX']],
  ['nagoya', ['NGO']],
  ['tromso', ['TOS']],
  ['wroclaw', ['WRO']],
  ['michigan', ['DTW']],
  ['virginia', ['IAD', 'DCA']],
  ['ohio', ['CMH', 'CLE']],
  ['usa', ['ATL']],
  ['russia', ['SVO', 'LED']],
  ['London, United Kingdom', ['LHR', 'LGW']],
];

describe('searchAirports', () => {
  for (const [query, codes] of FIRST) {
    it(`"${query}" starts with ${codes.join(', ')}`, () => {
      assert.deepEqual(searchAirports(query).slice(0, codes.length).map((r) => r.code), codes);
    });
  }

  it('names the country, and finds nothing for a word no airport has', () => {
    assert.equal(searchAirports('MUC')[0].country, 'Germany');
    assert.deepEqual(searchAirports('zzzz'), []);
  });

  it('lists only airports it has, and names every country', () => {
    const known = new Set(airports.map((a) => a.code));
    const listed = [...BUSIEST_AIRPORTS, ...PLACES.flatMap((p) => p.airports)];
    assert.deepEqual(listed.filter((code) => !known.has(code)), []);
    assert.deepEqual(airports.filter((a) => !COUNTRY_NAMES[a.country]), []);
  });

  it('returns nothing for queries under 2 characters', () => {
    assert.deepEqual(searchAirports(''), []);
    assert.deepEqual(searchAirports('s'), []);
  });

  it('ranks an exact code match first, case-insensitively', () => {
    const results = searchAirports('sea');
    assert.ok(results.length > 0);
    assert.equal(results[0].code, 'SEA');
    assert.equal(results[0].type, 'AIRPORT');
  });

  it('finds airports by city name', () => {
    const results = searchAirports('seattle');
    assert.ok(results.some((r) => r.code === 'SEA'));
  });

  it('finds airports by airport name', () => {
    const results = searchAirports('heathrow');
    assert.ok(results.some((r) => r.code === 'LHR'));
  });

  it('caps results at 8', () => {
    // Broad two-letter prefix matches far more than 8 airports.
    assert.equal(searchAirports('sa').length, 8);
  });

  it('prefers code prefix matches over name substring matches', () => {
    const results = searchAirports('og');
    const codes = results.map((r) => r.code);
    assert.ok(codes.includes('OGG'));
    // Every code starting with the query outranks name-only matches.
    const prefixCount = codes.filter((c) => c.toLowerCase().startsWith('og')).length;
    assert.deepEqual(codes.slice(0, prefixCount), codes.slice(0, prefixCount).filter((c) => c.toLowerCase().startsWith('og')));
  });

  it('normalizes null cities to empty strings', () => {
    const results = searchAirports('sfo');
    for (const r of results) {
      assert.equal(typeof r.city, 'string');
      assert.equal(typeof r.country, 'string');
    }
  });
});

describe('findAirportByCode', () => {
  it('resolves exact codes case-insensitively', () => {
    const ogg = findAirportByCode('ogg');
    assert.ok(ogg);
    assert.equal(ogg.code, 'OGG');
    assert.equal(typeof ogg.city, 'string');
    assert.equal(findAirportByCode(' sea ')?.code, 'SEA');
  });

  it('returns null for unknown or non-3-letter input', () => {
    assert.equal(findAirportByCode(''), null);
    assert.equal(findAirportByCode('SE'), null);
    assert.equal(findAirportByCode('SEAT'), null);
    assert.equal(findAirportByCode('ZZZ'), null);
  });
});
