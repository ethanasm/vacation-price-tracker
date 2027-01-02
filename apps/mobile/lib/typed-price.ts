/**
 * A price someone typed, as a number, and one shown to the cent. Pure. The website keeps a copy (apps/web/src/lib/typed-price.ts); keep the two in step.
 */

/**
 * The typed price without a dollar sign, separators or spaces. "185,25" means 185.25: some
 * number pads only have a comma. A comma that neither starts the cents nor groups thousands
 * stays ("1,850,25"), so what comes back isn't a price, rather than a hundred times one.
 */
export function plainPrice(text: string): string {
  const typed = text.replace(/[$\s]/g, '');
  if (/^\d+,\d{1,2}$/.test(typed)) return typed.replace(',', '.');
  return /^\d{1,3}(,\d{3})+(\.\d*)?$/.test(typed) ? typed.replace(/,/g, '') : typed;
}

/** The typed price, or null when it isn't dollars with at most two decimals. */
export function readPrice(text: string): number | null {
  const plain = plainPrice(text);
  return /^\d+(\.\d{1,2})?$/.test(plain) ? Number(plain) : null;
}

/** What a price field keeps of what is typed: digits and both separators, which `readPrice` reads. */
export function typedPrice(text: string): string {
  return text.replace(/[^0-9.,]/g, '');
}

/** Whole cents of a price, or 0 when it is not a number. */
export function toCents(value: string | number): number {
  const n = typeof value === 'number' ? value : Number.parseFloat(value);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

/** `$1,488` when whole, `$1,488.50` otherwise. */
export function formatMoney(value: string | number): string {
  if (!Number.isFinite(Number.parseFloat(String(value)))) return '—';
  const cents = toCents(value);
  const dollars = Math.floor(cents / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const rest = cents % 100;
  return rest === 0 ? `$${dollars}` : `$${dollars}.${String(rest).padStart(2, '0')}`;
}
