/** Whether to thank someone for subscribing: their account was locked while the app was open, and now it isn't. */
import { thankYou, type Plan } from './plan';

export interface Lock {
  userId: string;
  locked: boolean;
  /** Locked by a failed payment. Fixing that is not subscribing. Undefined until the plan has said. */
  owing: boolean | undefined;
}

/** Whether this plan lets someone in. */
const isOpen = (plan: Plan): boolean => plan.state !== 'new' && plan.state !== 'ended';

/**
 * What to remember about the lock, whether it has just opened for someone new, and whether thanks still
 * waiting to be shown are out of place: locked again, or an open plan with nothing to say.
 */
export function followLock(
  before: Lock | null,
  userId: string | undefined,
  locked: boolean | undefined,
  plan: Plan | undefined,
): { lock: Lock | null; thank: boolean; forget: boolean } {
  const forget = locked === true || (plan !== undefined && isOpen(plan) && !thankYou(plan, 0));
  if (!userId) return { lock: null, thank: false, forget };
  const mine = before?.userId === userId ? before : null;
  if (locked === undefined) return { lock: mine, thank: false, forget };
  if (!locked) return { lock: { userId, locked, owing: undefined }, thank: mine?.locked === true && mine.owing === false, forget };
  // Coming back to the app reads the plan and the account side by side. An open plan is news of what comes next.
  return { lock: { userId, locked, owing: plan && !isOpen(plan) ? plan.payment_failed : mine?.owing }, thank: false, forget };
}
