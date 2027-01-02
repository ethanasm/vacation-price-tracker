import { findAirportByCode } from '@/lib/locations';

/** The place an airport code serves ("Munich" for MUC), or null for an unknown code. */
export function placeFor(code: string): string | null {
  const airport = findAirportByCode(code);
  return airport ? airport.city || airport.code : null;
}
