/**
 * The cutoff time as typed on a phone: digits alone, with AM or PM beside them, because a
 * number pad has no colon and a receipt may use either clock. Pure.
 */
import { COMMON_ZONES, OTHER_ZONES } from './time-zones';

export type Half = 'AM' | 'PM';

/** "6:00" from "600", "18:00" from "1800". */
export function timeText(typed: string): string {
  const digits = typed.replace(/\D/g, '').slice(0, 4);
  return digits.length < 3 ? digits : `${digits.slice(0, -2)}:${digits.slice(-2)}`;
}

/** The hour and minute typed, or null until they are a time. */
function parts(text: string): { hour: number; minute: string } | null {
  const found = /^(\d{1,2}):([0-5]\d)$/.exec(text);
  const hour = Number(found?.[1]);
  return found && hour < 24 ? { hour, minute: found[2] } : null;
}

/** Whether this time reads both ways, so AM or PM must be chosen. 0:30 and 18:00 read one way. */
export function needsHalf(text: string): boolean {
  const hour = parts(text)?.hour ?? 0;
  return hour >= 1 && hour <= 12;
}

/** "18:00", or "" while it isn't a whole time yet. */
export function readTime(text: string, half: Half | null): string {
  const time = parts(text);
  if (!time) return '';
  let { hour } = time;
  if (needsHalf(text)) {
    if (!half) return '';
    hour = (hour % 12) + (half === 'PM' ? 12 : 0);
  }
  return `${String(hour).padStart(2, '0')}:${time.minute}`;
}

/** A saved "18:00" as the boxes show it: "6:00" and PM. */
export function shownTime(time: string): { text: string; half: Half | null } {
  const saved = parts(time);
  if (!saved) return { text: '', half: null };
  return { text: `${saved.hour % 12 || 12}:${saved.minute}`, half: saved.hour < 12 ? 'AM' : 'PM' };
}

const MOST_ZONES = 8;

/** The time zones a search finds, or the common ones before anything is typed. */
export function findZones(query: string): readonly string[] {
  const words = query.toLowerCase().split(/[\s_/,]+/).filter(Boolean);
  if (words.length === 0) return COMMON_ZONES;
  const place = (zone: string) => zone.toLowerCase().split(/[_/]/);
  return [...COMMON_ZONES, ...OTHER_ZONES]
    .filter((zone) => words.every((word) => place(zone).some((part) => part.startsWith(word))))
    .slice(0, MOST_ZONES);
}
