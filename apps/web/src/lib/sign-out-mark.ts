/**
 * When someone last signed out in this browser. The other open tabs hear it change,
 * and a tab that was asleep or brought back with Back compares it on waking.
 */
const KEY = "vpt:signed-out";

export function markSignOut(): void {
  try {
    localStorage.setItem(KEY, String(Date.now()));
  } catch {
    // Storage is blocked: the other tabs find out when they next ask the server.
  }
}

export function lastSignOut(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}
