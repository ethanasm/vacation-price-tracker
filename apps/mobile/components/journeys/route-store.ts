import React from 'react';
import { createRouteStore } from '@/lib/pinpoints-store';
import { textStorage } from './form-store';

export const routeStore = createRouteStore(textStorage);

export const useWaitingRoute = () => React.useSyncExternalStore(routeStore.subscribe, routeStore.waiting, routeStore.waiting);
