/**
 * The viewer's calendar day of a moment. Mirrored by apps/mobile/lib/local-day.ts.
 * Kept out of format.ts so the many tests that mock "@/lib/format" still bucket
 * chart days with the real thing.
 */

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const HAS_OFFSET = /(?:Z|[+-]\d{2}:?\d{2})$/i;

const pad2 = (n: number) => String(n).padStart(2, "0");

/**
 * The viewer's calendar day ("YYYY-MM-DD") of a moment such as a snapshot's
 * `created_at`. Cutting the string at "T" gives the UTC day instead, which is
 * already tomorrow for an evening check in California. A timestamp without an
 * offset is read as UTC, which is how the API stores it. A plain date is a day
 * already and comes back unchanged. Junk gives "".
 *
 * `timeZone` (IANA name) replaces the viewer's zone; tests use it to pin one.
 */
export function localDayKey(iso: string | null | undefined, timeZone?: string): string {
  if (!iso) return "";
  if (DATE_ONLY.test(iso)) return iso;
  const ms = Date.parse(HAS_OFFSET.test(iso) ? iso : `${iso}Z`);
  if (Number.isNaN(ms)) return "";
  const at = new Date(ms);
  if (!timeZone) return `${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())}`;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}
