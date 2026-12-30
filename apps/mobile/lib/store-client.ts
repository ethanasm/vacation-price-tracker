/**
 * Buying the subscription from Apple, through RevenueCat's SDK. The SDK is passed
 * in, so tests cover this without it; lib/store.ios.ts passes the real one. What
 * a purchase opens is the server's decision (lib/subscribe.ts), never the phone's.
 */
import type { PurchasesOfferings, PurchasesPackage, PurchasesStoreProduct } from 'react-native-purchases';

/** The part of the SDK we use. */
export interface PurchasesSdk {
  configure(options: { apiKey: string; appUserID: string }): void;
  logIn(appUserID: string): Promise<unknown>;
  logOut(): Promise<unknown>;
  getOfferings(): Promise<Pick<PurchasesOfferings, 'current'>>;
  checkTrialOrIntroductoryPriceEligibility(ids: string[]): Promise<Record<string, { status: number }>>;
  purchasePackage(item: PurchasesPackage): Promise<unknown>;
  restorePurchases(): Promise<unknown>;
}

/** The SDK's INTRO_ELIGIBILITY_STATUS for "this person gets the free trial". */
const ELIGIBLE = 2;
/** The SDK's error code for a purchase a parent or the bank still has to approve. */
const PAYMENT_PENDING = '20';

export type PurchaseOutcome = 'bought' | 'cancelled' | 'pending';

export interface StoreOffer {
  /** A month's price in the person's own currency, as Apple writes it. */
  price: string;
  /** Whether Apple gives this person the free trial. */
  trial: boolean;
  buy(): Promise<PurchaseOutcome>;
}

export interface Store {
  /** Whose purchases these are. Call it before anything else; null when they sign out. */
  setUser(userId: string | null): Promise<void>;
  /** The monthly subscription, or null when Apple doesn't sell it here. */
  monthly(): Promise<StoreOffer | null>;
  /** Move what this Apple account bought before to the signed-in account. */
  restore(): Promise<void>;
}

async function getsTrial(sdk: PurchasesSdk, product: PurchasesStoreProduct): Promise<boolean> {
  if (product.introPrice?.price !== 0) return false;
  const answer = await sdk.checkTrialOrIntroductoryPriceEligibility([product.identifier]);
  // "Unknown" counts as no: never promise a free trial Apple may not give.
  return answer[product.identifier]?.status === ELIGIBLE;
}

export function createStore(sdk: PurchasesSdk, apiKey: string): Store {
  let configured = false;
  let current: string | null = null;
  // One at a time: a sign-out and the next sign-in must not cross.
  let last: Promise<void> = Promise.resolve();

  async function change(userId: string | null): Promise<void> {
    if (userId === current) return;
    if (userId === null) await sdk.logOut();
    else if (configured) await sdk.logIn(userId);
    else sdk.configure({ apiKey, appUserID: userId });
    configured = true;
    current = userId;
  }

  async function buy(item: PurchasesPackage): Promise<PurchaseOutcome> {
    try {
      await sdk.purchasePackage(item);
      return 'bought';
    } catch (err) {
      const problem = err as { userCancelled?: boolean | null; code?: string };
      if (problem.userCancelled) return 'cancelled';
      if (problem.code === PAYMENT_PENDING) return 'pending';
      throw err;
    }
  }

  return {
    setUser(userId) {
      last = last.catch(() => undefined).then(() => change(userId));
      return last;
    },

    async monthly() {
      await last;
      const item = (await sdk.getOfferings()).current?.monthly;
      if (!item) return null;
      return { price: item.product.priceString, trial: await getsTrial(sdk, item.product), buy: () => buy(item) };
    },

    async restore() {
      await last;
      await sdk.restorePurchases();
    },
  };
}
