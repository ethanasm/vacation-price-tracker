import type { Store } from './store-client';

/** Only the iPhone app sells anything (store.ios.ts). Android and the web build have no store. */
export const store: Store | null = null as Store | null;
