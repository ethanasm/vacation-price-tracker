/** Whether to thank someone for subscribing: their account was locked while the app was open, and now it isn't. */
import type { Plan } from './plan';

export interface Lock {
  userId: string;
  locked: boolean;
  /** Locked by a failed payment. Fixing that is not subscribing. Undefined until the plan has said. */
  owing: boolean | undefined;
}

/** Whether this plan lets someone in. */
export const isOpen = (plan: Plan): boolean => plan.state !== 'new' && plan.state !== 'ended';

/** What to remember about the lock, and whether it has just opened for someone new. */
export function followLock(
  before: Lock | null,
  userId: string | undefined,
  locked: boolean | undefined,
  plan: Plan | undefined,
): { lock: Lock | null; thank: boolean } {
  if (!userId) return { lock: null, thank: false };
  const mine = before?.userId === userId ? before : null;
  if (locked === undefined) return { lock: mine, thank: false };
  if (!locked) return { lock: { userId, locked, owing: false }, thank: mine?.locked === true && mine.owing === false };
  // Coming back to the app reads the plan and the account side by side. An open plan is news of what comes next.
  return { lock: { userId, locked, owing: plan && !isOpen(plan) ? plan.payment_failed : mine?.owing }, thank: false };
}
