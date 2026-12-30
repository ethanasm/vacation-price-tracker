/** Whether to thank someone for subscribing: their account was locked while the app was open, and now it isn't. */
import type { Plan } from './plan';

export interface Lock {
  userId: string;
  locked: boolean;
  /** Locked by a failed payment. Fixing that is not subscribing. */
  owing: boolean;
}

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
  if (!locked) return { lock: { userId, locked, owing: false }, thank: mine?.locked === true && !mine.owing };
  // Coming back to the app reads the plan and the account side by side. An open plan is news of what comes next.
  const closed = plan && (plan.state === 'new' || plan.state === 'ended');
  return { lock: { userId, locked, owing: closed ? plan.payment_failed : (mine?.owing ?? false) }, thank: false };
}
