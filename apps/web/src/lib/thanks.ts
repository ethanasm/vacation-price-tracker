/**
 * Whom to thank after paying. Stripe's page is another website, so the account is noted in this browser
 * before going there, and the note is gone once the thank-you message has shown.
 */
const KEY = "vpt-thank-subscriber";

export function expectThanks(userId: string): void {
  try {
    localStorage.setItem(KEY, userId);
  } catch {
    // Storage is off in this browser: the app opens without the message.
  }
}

export function expectsThanks(userId: string): boolean {
  try {
    return localStorage.getItem(KEY) === userId;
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
