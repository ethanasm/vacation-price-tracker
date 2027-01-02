import { Platform } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useApiClient } from '@/lib/api/provider';
import type { CurrentUser } from '@/lib/api/client';
import { useAuth } from '@/lib/auth';
import type { Plan } from '@/lib/plan';
import { store } from '@/lib/store';
import type { PurchaseOutcome, StoreOffer } from '@/lib/store-client';
import { unlock, UNLOCK_WAITS } from '@/lib/subscribe';
import { errorMessage, logClientEvent } from '@/lib/telemetry';

/** For someone who closed Apple's sheet, and for someone whose purchase Apple stopped. We can't tell which. */
export const ENDED =
  'Apple ended the purchase before it finished. If you didn’t cancel it, tap Restore purchase in a minute. If that ' +
  'finds nothing, try again.';

/** Why nothing can be bought here, or null when it can. */
export function closedText(plan: Plan): string | null {
  if (!plan.checkout_open) return "Subscriptions aren't open yet. Please come back soon.";
  if (Platform.OS !== 'ios') return "You can't subscribe in this version of the app yet.";
  return store ? null : 'Update the app in the App Store to subscribe.';
}

/** What Apple sells this person, and for how much. */
export function useStoreOffer(userId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['store-offer', userId],
    queryFn: async () => {
      await store?.setUser(userId);
      return (await store?.monthly()) ?? null;
    },
    enabled,
  });
}

/** Apple's sheet, with what came of it. `onBought` ends before the button stops spinning. */
export function useBuy(
  item: StoreOffer,
  told: { onBought: () => Promise<void>; onEnded: (outcome: Exclude<PurchaseOutcome, 'bought'>) => void; onFailed: () => void },
) {
  return useMutation({
    mutationFn: async () => {
      const outcome = await item.buy();
      if (outcome === 'bought') await told.onBought();
      return outcome;
    },
    onSuccess: (outcome) => {
      // Apple can report its own failed sign-in as a cancelled purchase too, so this may be news to the person.
      if (outcome === 'cancelled') {
        logClientEvent('store.purchase.cancelled', { message: 'Apple ended a purchase as cancelled', level: 'warn' });
      }
      if (outcome !== 'bought') told.onEnded(outcome);
    },
    onError: (err) => {
      logClientEvent('store.purchase.failed', {
        message: errorMessage(err),
        context: { code: (err as { code?: string } | null)?.code },
      });
      told.onFailed();
    },
  });
}

/** Letting an account in once a store says it has paid. */
export function useUnlock() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const userId = useAuth().user?.id;

  /** Follow the account into the app once it is open. The gate in app/_layout.tsx does the rest. */
  const open = (me: CurrentUser): void => {
    queryClient.setQueryData<CurrentUser>(['me'], me);
    void queryClient.invalidateQueries({ queryKey: ['plan'] });
  };
  return {
    /** Right after buying. False when Apple hasn't told the server yet. */
    afterBuying: async (): Promise<boolean> => {
      const me = await unlock(api, UNLOCK_WAITS).catch(() => null);
      if (me) open(me);
      return me !== null;
    },
    /** Asks both stores what this person bought before. False when the account stays locked. */
    restore: async (): Promise<boolean> => {
      if (store && userId) {
        await store.setUser(userId);
        await store.restore();
      }
      const me = await unlock(api);
      if (me) open(me);
      return me !== null;
    },
  };
}
