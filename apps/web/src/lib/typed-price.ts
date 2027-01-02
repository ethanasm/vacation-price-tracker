/**
 * A price someone typed, as a number. Pure. The mobile app keeps a copy (apps/mobile/lib/typed-price.ts); keep the two in step.
 */

/**
 * The typed price without a dollar sign, separators or spaces. "185,25" means 185.25:
 * some number pads only have a comma.
 */
export function plainPrice(text: string): string {
  const typed = text.replace(/[$\s]/g, "");
  return /^\d+,\d{1,2}$/.test(typed) ? typed.replace(",", ".") : typed.replace(/,/g, "");
}

/** The typed price, or null when it isn't dollars with at most two decimals. */
export function readPrice(text: string): number | null {
  const plain = plainPrice(text);
  return /^\d+(\.\d{1,2})?$/.test(plain) ? Number(plain) : null;
}
