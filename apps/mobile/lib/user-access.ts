/**
 * Words for the admin Users card (GET /v1/user-access): the seat and spend
 * summary, each user's spend against the daily cap, and their badges. Pure, so
 * the card only lays the text out. Kept in step with
 * apps/web/src/lib/user-access.ts.
 */

/** The fields of a `UserAccessItem` this module reads. */
export interface AccessUser {
  id: string;
  approved: boolean;
  admitted: boolean;
  exempt: boolean;
  is_admin: boolean;
  spent_today_usd: number | null;
  hit_cap_today: boolean;
}

/** The fields of a `UserAccessResponse` the summary line reads. */
export interface AccessSummary {
  cap_usd: number;
  max_users: number;
  seats_used: number;
  spent_today_usd: number | null;
}

/** Dollars and cents: '$0.50'. */
export function usd(amount: number): string {
  return `$${amount.toFixed(2)}`;
}

/** '3 of 10 seats used. Cap $0.50 per user per day. Spent today: $1.37.' */
export function seatsSummary(summary: AccessSummary): string {
  const seats = `${summary.seats_used} of ${summary.max_users} seats used.`;
  const cap = `Cap ${usd(summary.cap_usd)} per user per day.`;
  const spent = summary.spent_today_usd === null ? '' : ` Spent today: ${usd(summary.spent_today_usd)}.`;
  return `${seats} ${cap}${spent}`;
}

/** A user's spend today against the cap: '$0.12 of $0.50', '$1.25, no cap', or 'Spend unavailable'. */
export function spendText(user: Pick<AccessUser, 'spent_today_usd' | 'exempt'>, capUsd: number): string {
  if (user.spent_today_usd === null) return 'Spend unavailable';
  if (user.exempt) return `${usd(user.spent_today_usd)}, no cap`;
  return `${usd(user.spent_today_usd)} of ${usd(capUsd)}`;
}

export interface AccessBadge {
  label: string;
  /** `hold` marks something that blocks the user; `neutral` is plain information. */
  tone: 'neutral' | 'hold';
}

/** The badges that apply to a user, in a fixed order. */
export function accessBadges(
  user: Omit<AccessUser, 'id' | 'spent_today_usd'>,
  signupRequiresApproval: boolean,
): AccessBadge[] {
  const badges: AccessBadge[] = [];
  if (user.is_admin) badges.push({ label: 'Admin', tone: 'neutral' });
  if (user.exempt) badges.push({ label: 'No cap', tone: 'neutral' });
  if (user.hit_cap_today) badges.push({ label: 'Hit cap today', tone: 'hold' });
  if (!user.admitted) badges.push({ label: 'Not on allowlist', tone: 'hold' });
  if (!user.approved && signupRequiresApproval) badges.push({ label: 'Waiting', tone: 'neutral' });
  return badges;
}

/** The list with one user's `approved` set: the optimistic switch flip, and its rollback. */
export function withApproved<U extends { id: string; approved: boolean }, R extends { users: U[] }>(
  access: R,
  userId: string,
  approved: boolean,
): R {
  return { ...access, users: access.users.map((user) => (user.id === userId ? { ...user, approved } : user)) };
}

/** The list with one user replaced by the server's updated copy. */
export function withUser<U extends { id: string }, R extends { users: U[] }>(access: R, updated: U): R {
  return { ...access, users: access.users.map((user) => (user.id === updated.id ? updated : user)) };
}

/** The server's `detail` sentence on a failed call (an `ApiError`), or null. */
export function errorDetail(err: unknown): string | null {
  const detail = err instanceof Error ? (err as { detail?: unknown }).detail : null;
  return typeof detail === 'string' && detail ? detail : null;
}
