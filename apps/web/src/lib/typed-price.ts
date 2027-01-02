/**
 * A price someone typed, as a number, and one shown to the cent. Pure. The mobile app keeps a copy (apps/mobile/lib/typed-price.ts); keep the two in step.
 */

/**
 * The typed price without a dollar sign, separators or spaces. "185,25" means 185.25: some
 * number pads only have a comma. A comma that neither starts the cents nor groups thousands
 * stays ("1,850,25"), so what comes back isn't a price, rather than a hundred times one.
 */
export function plainPrice(text: string): string {
  const typed = text.replace(/[$\s]/g, "");
  if (/^\d+,\d{1,2}$/.test(typed)) return typed.replace(",", ".");
  return /^\d{1,3}(,\d{3})+(\.\d*)?$/.test(typed) ? typed.replace(/,/g, "") : typed;
}

/** The typed price, or null when it isn't dollars with at most two decimals. */
export function readPrice(text: string): number | null {
  const plain = plainPrice(text);
  return /^\d+(\.\d{1,2})?$/.test(plain) ? Number(plain) : null;
}

/** `$1,488` when whole, `$1,488.50` otherwise. */
export function formatMoney(value: number | string): string {
  const n = typeof value === "number" ? value : Number.parseFloat(value);
  if (!Number.isFinite(n)) return "—";
  const cents = Math.round(n * 100);
  const digits = cents % 100 === 0 ? 0 : 2;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(cents / 100);
}
