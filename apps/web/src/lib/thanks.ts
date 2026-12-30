/**
 * Whom to thank after paying. Stripe's page is another website, so the account is noted in this browser
 * before going there, and the note is gone once the thank-you message has shown.
 */
const KEY = "vpt-thank-subscriber";
/** Stripe's page can be paid for a day. An older note is about a purchase that never happened. */
const LASTS_MS = 86_400_000;

export function expectThanks(userId: string): void {
  try {
    localStorage.setItem(KEY, `${userId} ${Date.now()}`);
  } catch {
    // Storage is off in this browser: the app opens without the message.
  }
}

export function expectsThanks(userId: string): boolean {
  try {
    const [noted, at] = (localStorage.getItem(KEY) ?? "").split(" ");
    return noted === userId && Date.now() - Number(at) < LASTS_MS;
  } catch {
    return false;
  }
}

export function forgetThanks(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Nothing was saved either.
  }
}
