/**
 * Airport search over the static airport list. The mobile twin of
 * apps/web/src/lib/airport-search.ts: keep the two in step.
 */
import { airports, type Airport } from './airports-data';
import { BUSIEST_AIRPORTS, COUNTRY_NAMES, PLACES } from './places-data';

export interface LocationResult {
  code: string;
  name: string;
  city: string;
  /** The country's name. */
  country: string;
  type: 'AIRPORT';
}

const MAX_RESULTS = 8;

function toResult(airport: Airport): LocationResult {
  return {
    code: airport.code,
    name: airport.name,
    city: airport.city ?? '',
    country: COUNTRY_NAMES[airport.country] ?? airport.country,
    type: 'AIRPORT',
  };
}

/** Letters that have no accent to strip: they are their own letter in Unicode. */
const LETTERS: Record<string, string> = { ø: 'o', ł: 'l', æ: 'ae', œ: 'oe', đ: 'd', ð: 'd', þ: 'th', ß: 'ss', ı: 'i' };

/** Lowercase, without accents or punctuation: "Zürich" is found by "zurich", "St. Lucia" by "st lucia". */
function plain(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[øłæœđðþßı]/g, (letter) => LETTERS[letter])
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

interface Entry {
  airport: Airport;
  code: string;
  city: string;
  /** The city without its suffix: "Sydney" of "Sydney (Mascot)". */
  shortCity: string;
  name: string;
  country: string;
  /** Lower is busier; every airport not on the list ties for last. */
  rank: number;
}

let entries: Entry[] | undefined;
let places: { names: string[]; airports: readonly string[] }[] | undefined;

/** Built on the first search: a few thousand rows that most visits never need. */
function index(): { entries: Entry[]; places: NonNullable<typeof places> } {
  if (!entries) {
    const ranks = new Map(BUSIEST_AIRPORTS.map((code, rank) => [code, rank]));
    entries = airports.map((airport) => ({
      airport,
      code: airport.code.toLowerCase(),
      city: plain(airport.city ?? ''),
      shortCity: plain((airport.city ?? '').split(/[(,/]/)[0]),
      name: plain(airport.name),
      country: plain(COUNTRY_NAMES[airport.country] ?? ''),
      rank: ranks.get(airport.code) ?? BUSIEST_AIRPORTS.length,
    }));
  }
  places ??= PLACES.map((place) => ({ names: place.names.map(plain), airports: place.airports }));
  return { entries, places };
}

/** Whether a word of `text` starts with `query` ("jose" in "san jose"). */
const wordStarts = (text: string, query: string) => ` ${text}`.includes(` ${query}`);

/**
 * How well an airport matches, best first, or undefined for no match. A busy
 * airport that matches loosely beats a small one that matches exactly: 'Athens'
 * is ATH, whose city is listed as Spata, before the one in Georgia.
 */
function tier(entry: Entry, query: string): number | undefined {
  const { code, city, shortCity, name, country } = entry;
  const small = entry.rank === BUSIEST_AIRPORTS.length ? 3 : 0;
  if (city === query || shortCity === query || country === query) return 2 + small;
  if (code.startsWith(query) || city.startsWith(query)) return 3 + small;
  if (wordStarts(city, query) || wordStarts(name, query)) return 4 + small;
  if (query.length >= 3 && wordStarts(country, query)) return 8;
  if (city.includes(query) || name.includes(query)) return 9;
  // 'london united kingdom', as the list itself writes it.
  const all = `${city} ${name} ${country}`;
  if (query.includes(' ') && query.split(' ').every((word) => wordStarts(all, word))) return 10;
  return undefined;
}

/** The airports of every place the query names (1) or starts to name (3), in the place's own order. */
function placeMatches(query: string): Map<string, { tier: number; order: number }> {
  const found = new Map<string, { tier: number; order: number }>();
  for (const place of index().places) {
    const exact = place.names.includes(query);
    if (!exact && !(query.length >= 3 && place.names.some((name) => name.startsWith(query)))) continue;
    place.airports.forEach((code, order) => {
      const match = { tier: exact ? 1 : 3, order };
      const known = found.get(code);
      if (!known || match.tier < known.tier) found.set(code, match);
    });
  }
  return found;
}

/**
 * Airports for what someone typed: a code, a city, an airport, an island or
 * region ("Maui"), a city code ("NYC") or a country. The best matches come
 * first, and between equal ones the busiest airport.
 */
export function searchAirports(text: string): LocationResult[] {
  const query = plain(text);
  if (query.length < 2) return [];
  const inPlaces = placeMatches(query);
  const scored: { entry: Entry; tier: number; order: number }[] = [];
  for (const entry of index().entries) {
    const own = tier(entry, query);
    const place = inPlaces.get(entry.airport.code);
    // A named place keeps its own order ("Hawaii" is Honolulu, then Maui).
    if (place?.tier === 1) scored.push({ entry, tier: 1, order: place.order });
    else if (entry.code === query) scored.push({ entry, tier: 0, order: 0 });
    else if (own !== undefined || place) {
      scored.push({ entry, tier: Math.min(own ?? Infinity, place?.tier ?? Infinity), order: entry.rank });
    }
  }
  // "USA" is the country, not the airfield with that code.
  const named = scored.some((match) => match.tier === 1);
  const isSmallCode = (match: { entry: Entry; tier: number }) =>
    named && match.tier === 0 && match.entry.rank === BUSIEST_AIRPORTS.length;
  for (const match of scored) if (isSmallCode(match)) match.tier = 2;
  const byCode = (entry: Entry) => (entry.code.startsWith(query) ? 0 : 1);
  scored.sort((a, b) => a.tier - b.tier || a.order - b.order || byCode(a.entry) - byCode(b.entry));
  return scored.slice(0, MAX_RESULTS).map(({ entry }) => toResult(entry.airport));
}

/** Exact IATA-code lookup (case-insensitive); null when unknown. */
export function findAirportByCode(code: string): LocationResult | null {
  const wanted = code.trim().toUpperCase();
  if (wanted.length !== 3) return null;
  const airport = airports.find((candidate) => candidate.code === wanted);
  return airport ? toResult(airport) : null;
}
