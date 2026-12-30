/** Airlines by code and name. The twin of apps/web/src/lib/airlines.ts: keep the two in step. */

/** Display names by IATA code. */
export const AIRLINE_NAMES: Record<string, string> = {
  UA: "United",
  AA: "American",
  DL: "Delta",
  WN: "Southwest",
  B6: "JetBlue",
  AS: "Alaska",
  NK: "Spirit",
  F9: "Frontier",
  HA: "Hawaiian",
  SY: "Sun Country",
  BA: "British Airways",
  LH: "Lufthansa",
  AF: "Air France",
  KL: "KLM",
  EK: "Emirates",
  QR: "Qatar Airways",
  SQ: "Singapore",
  CX: "Cathay Pacific",
  NH: "ANA",
  JL: "JAL",
  KE: "Korean Air",
  AC: "Air Canada",
  WS: "WestJet",
  QF: "Qantas",
  VS: "Virgin Atlantic",
  VA: "Virgin Australia",
  FI: "Icelandair",
  DY: "Norwegian",
  FR: "Ryanair",
  U2: "easyJet",
  VY: "Vueling",
  IB: "Iberia",
  TP: "TAP Portugal",
  LO: "LOT",
  LX: "Swiss",
  OS: "Austrian",
  SN: "Brussels",
  EI: "Aer Lingus",
  AY: "Finnair",
  SK: "SAS",
  TK: "Turkish",
  EY: "Etihad",
  RJ: "Royal Jordanian",
  LY: "El Al",
  MS: "EgyptAir",
  SA: "South African",
  CM: "Copa",
  AV: "Avianca",
  LA: "LATAM",
  AM: "Aeromexico",
  AI: "Air India",
  AK: "AirAsia",
  AT: "Royal Air Maroc",
  AZ: "ITA Airways",
  BF: "French bee",
  BR: "EVA Air",
  CA: "Air China",
  CI: "China Airlines",
  CZ: "China Southern",
  DE: "Condor",
  ET: "Ethiopian",
  EW: "Eurowings",
  FJ: "Fiji Airways",
  G4: "Allegiant",
  GA: "Garuda Indonesia",
  HU: "Hainan",
  JX: "Starlux",
  KQ: "Kenya Airways",
  MH: "Malaysia Airlines",
  MU: "China Eastern",
  MX: "Breeze",
  NZ: "Air New Zealand",
  OZ: "Asiana",
  PD: "Porter",
  PR: "Philippine Airlines",
  SV: "Saudia",
  TG: "Thai Airways",
  TR: "Scoot",
  TS: "Air Transat",
  VN: "Vietnam Airlines",
  W6: "Wizz Air",
  Y4: "Volaris",
  ZG: "ZIPAIR",
};

/** Other names people type. */
const ALIASES: Record<string, string> = {
  "all nippon airways": "NH",
  "iberia lineas aereas": "IB",
  "japan airlines": "JL",
  "jet blue": "B6",
  "scandinavian airlines": "SK",
};

export interface Airline {
  code: string;
  name: string;
}

const AIRLINES: Airline[] = Object.entries(AIRLINE_NAMES).map(([code, name]) => ({ code, name }));

const MAX_FOUND = 5;

/** "United Airlines" and "united" are the same airline. */
function plain(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/ (airlines?|airways|air lines)$/, "");
}

/** How well an airline fits what was typed: lower is better, null when it doesn't. */
function rank(airline: Airline, typed: string): number | null {
  const name = airline.name.toLowerCase();
  if (airline.code.toLowerCase() === typed) return 0;
  if (plain(name) === plain(typed)) return 1;
  if (name.startsWith(typed)) return 2;
  if (name.includes(` ${typed}`) || (typed.length > 2 && aliasOf(typed) === airline.code)) return 3;
  return null;
}

function aliasOf(typed: string): string | undefined {
  const key = Object.keys(ALIASES).find((alias) => alias.startsWith(typed));
  return key && ALIASES[key];
}

/** Airlines whose name or code matches, best first, without the ones already picked. */
export function searchAirlines(text: string, picked: string[] = []): Airline[] {
  const typed = text.trim().toLowerCase().replace(/\s+/g, " ");
  if (!typed) return [];
  return AIRLINES.map((airline) => ({ airline, score: rank(airline, typed) }))
    .filter((found): found is { airline: Airline; score: number } => found.score !== null)
    .filter((found) => !picked.includes(found.airline.code))
    .sort((a, b) => a.score - b.score || a.airline.name.localeCompare(b.airline.name))
    .slice(0, MAX_FOUND)
    .map((found) => found.airline);
}

export const AIRLINE_NOT_FOUND = "Pick an airline from the list, or type its two-letter code.";

/**
 * The code for a typed code or name. Two characters are a code, kept as typed even
 * when the table has no name for it. A name has to be exact or fit one airline
 * only: null when it fits none or several, so nobody gets an airline they didn't mean.
 */
export function airlineCode(text: string): string | null {
  const code = text.trim().toUpperCase();
  if (/^(?=.*[A-Z])[A-Z0-9]{2}$/.test(code)) return code;
  const name = plain(text);
  if (!name) return null;
  const typed = text.trim().toLowerCase().replace(/\s+/g, " ");
  const exact = AIRLINES.find((airline) => airline.name.toLowerCase() === typed);
  if (exact) return exact.code;
  // Without "Airlines", so "United Airlines" finds United, and "China" fits several.
  const found = searchAirlines(name);
  return found.length === 1 ? found[0].code : null;
}

/** The picked codes plus the airline still in the text field, so a name typed just before saving counts. */
export function withTypedAirline(codes: string[], text: string): string[] {
  const code = airlineCode(text);
  return code && !codes.includes(code) ? [...codes, code] : codes;
}
