/** Opening the app after paying: the server reads the purchase from the store and decides. */
import type { ApiClient, CurrentUser } from './api/client';

/** How long to wait before each look, in ms: a purchase usually shows up at once. */
export const UNLOCK_WAITS = [0, 2_000, 4_000, 8_000] as const;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The account once it is open, or null when it stayed locked. Fails only when
 * every look failed, so "nothing found" is never said without having looked.
 */
export async function unlock(
  api: Pick<ApiClient, 'getMe' | 'refreshBilling'>,
  waits: readonly number[] = [0],
  wait: (ms: number) => Promise<void> = sleep,
): Promise<CurrentUser | null> {
  let failure: unknown = null;
  let looked = false;
  for (const ms of waits) {
    await wait(ms);
    try {
      let missed: unknown = null;
      await api.refreshBilling().catch((err: unknown) => {
        // It may still have saved what one of the stores said, so look all the same.
        missed = err ?? new Error('The stores were not asked');
      });
      const me = await api.getMe();
      if (!me.locked) return me;
      if (missed) throw missed;
      looked = true;
    } catch (err) {
      failure = err;
    }
  }
  if (!looked) throw failure;
  return null;
}
