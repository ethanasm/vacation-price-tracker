/**
 * Where the gate in app/_layout.tsx sends someone because of their subscription,
 * or null to leave them where they are. `segment` is the first part of the route;
 * `locked` is undefined until the server has said.
 */
export function lockRoute(segment: string | undefined, locked: boolean | undefined): '/subscribe' | '/(tabs)' | null {
  if (locked === true) {
    // Settings stays open, to manage a subscription and to delete the account.
    return segment === 'subscribe' || segment === 'settings' || segment === '(auth)' ? null : '/subscribe';
  }
  return locked === false && segment === 'subscribe' ? '/(tabs)' : null;
}
