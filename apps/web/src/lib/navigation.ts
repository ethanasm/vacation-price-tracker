export function redirectTo(url: string): void {
  globalThis.location.assign(url);
}

/** Out of the app with a full page load. The server sends whoever is signed in now to their trips. */
export function leaveApp(): void {
  globalThis.location.replace("/");
}
