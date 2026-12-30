import { NativeModules } from 'react-native';
import Purchases from 'react-native-purchases';
import { REVENUECAT_IOS_KEY } from './env';
import { createStore, type Store } from './store-client';

/**
 * Apple's store, or null where the app can't sell: no key, or an installed app from
 * before the SDK was added, which an over-the-air update still reaches.
 */
export const store: Store | null =
  REVENUECAT_IOS_KEY && NativeModules.RNPurchases ? createStore(Purchases, REVENUECAT_IOS_KEY) : null;
