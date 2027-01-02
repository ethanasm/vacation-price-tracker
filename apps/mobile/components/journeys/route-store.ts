import React from 'react';
import type { Waiting } from '@/lib/pinpoints';
import { createRouteStore } from '@/lib/pinpoints-store';
import { textStorage } from './form-store';

export const routeStore = createRouteStore(textStorage);

/** The route that waits here. It changes once more when its half hour is over. */
export function useWaitingRoute(): Waiting | null {
  const route = React.useSyncExternalStore(routeStore.subscribe, routeStore.waiting, routeStore.waiting);
  const until = route?.until;
  React.useEffect(() => {
    if (until === undefined || until <= Date.now()) return;
    const timer = setTimeout(() => {
      const held = routeStore.waiting();
      if (held) routeStore.keep({ ...held });
    }, until - Date.now() + 10);
    return () => clearTimeout(timer);
  }, [until]);
  return route;
}

/** For the whole app: a route that waits is `userId`'s as soon as that is known, with or without a plan. */
export function useOwnedRoute(userId: string | null): void {
  const route = useWaitingRoute();
  React.useEffect(() => {
    if (route && userId) routeStore.claim(userId);
  }, [route, userId]);
}
