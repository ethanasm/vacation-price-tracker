export function redirectTo(url: string): void {
  globalThis.location.assign(url);
}

/**
 * Out of the app with a full page load. The server sends whoever is signed in now to their
 * trips, unless the page is "/?signedout=1".
 */
export function leaveApp(page = "/"): void {
  globalThis.location.replace(page);
}
