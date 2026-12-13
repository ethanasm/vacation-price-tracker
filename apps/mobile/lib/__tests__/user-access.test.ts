import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  accessBadges,
  errorDetail,
  seatsSummary,
  spendText,
  usd,
  withApproved,
  withUser,
} from '../user-access';

const base = {
  id: 'u1',
  email: 'a@b.com',
  approved: true,
  admitted: true,
  exempt: false,
  is_admin: false,
  created_at: '2026-12-01T00:00:00Z',
  spent_today_usd: 0.12 as number | null,
  hit_cap_today: false,
};

describe('usd', () => {
  it('shows dollars and cents', () => {
    assert.equal(usd(0.5), '$0.50');
    assert.equal(usd(0), '$0.00');
    assert.equal(usd(1.254), '$1.25');
    assert.equal(usd(12), '$12.00');
  });
});

describe('seatsSummary', () => {
  it('gives seats, cap and total spend', () => {
    assert.equal(seatsSummary({ seats_used: 3, max_users: 10, cap_usd: 0.5, spent_today_usd: 1.37 }), '3 of 10 seats used. Cap $0.50 per user per day. Spent today: $1.37.');
  });

  it('leaves the spend sentence out when spend cannot be read', () => {
    assert.equal(seatsSummary({ seats_used: 1, max_users: 2, cap_usd: 2, spent_today_usd: null }), '1 of 2 seats used. Cap $2.00 per user per day.');
  });

  it('keeps a zero spend', () => {
    assert.equal(seatsSummary({ seats_used: 0, max_users: 5, cap_usd: 0.5, spent_today_usd: 0 }), '0 of 5 seats used. Cap $0.50 per user per day. Spent today: $0.00.');
  });
});

describe('spendText', () => {
  it('shows spend against the cap', () => {
    assert.equal(spendText(base, 0.5), '$0.12 of $0.50');
  });

  it('says no cap for an exempt user', () => {
    assert.equal(spendText({ spent_today_usd: 1.25, exempt: true }, 0.5), '$1.25, no cap');
  });

  it('says when spend cannot be read, exempt or not', () => {
    assert.equal(spendText({ spent_today_usd: null, exempt: false }, 0.5), 'Spend unavailable');
    assert.equal(spendText({ spent_today_usd: null, exempt: true }, 0.5), 'Spend unavailable');
  });
});

describe('accessBadges', () => {
  const labels = (user: Partial<typeof base>, requiresApproval = false) =>
    accessBadges({ ...base, ...user }, requiresApproval).map((badge) => badge.label);

  it('has none for an ordinary approved user', () => {
    assert.deepEqual(labels({}), []);
  });

  it('marks admins and exempt users', () => {
    assert.deepEqual(labels({ is_admin: true, exempt: true }), ['Admin', 'No cap']);
  });

  it('marks a user who hit the cap today or is off the allowlist as holds', () => {
    assert.deepEqual(accessBadges({ ...base, hit_cap_today: true, admitted: false }, false), [
      { label: 'Hit cap today', tone: 'hold' },
      { label: 'Not on allowlist', tone: 'hold' },
    ]);
  });

  it('says Waiting only when unapproved and the server requires approval', () => {
    assert.deepEqual(labels({ approved: false }, true), ['Waiting']);
    assert.deepEqual(labels({ approved: false }, false), []);
    assert.deepEqual(labels({ approved: true }, true), []);
  });

  it('keeps a fixed order when everything applies', () => {
    assert.deepEqual(labels({ is_admin: true, exempt: true, hit_cap_today: true, admitted: false, approved: false }, true), ['Admin', 'No cap', 'Hit cap today', 'Not on allowlist', 'Waiting']);
  });
});

describe('list updates', () => {
  const access = {
    users: [base, { ...base, id: 'u2', email: 'c@d.com', approved: false }],
    cap_usd: 0.5,
  };

  it("withApproved sets one user's switch and leaves the rest", () => {
    const next = withApproved(access, 'u2', true);
    assert.deepEqual(next.users.map((user) => user.approved), [true, true]);
    assert.equal(next.cap_usd, 0.5);
    // The input is not mutated, so it can serve as the rollback copy.
    assert.equal(access.users[1].approved, false);
  });

  it("withUser swaps in the server's copy", () => {
    const updated: typeof base = { ...base, id: 'u2', email: 'c@d.com', approved: true, spent_today_usd: 0.4 };
    const next = withUser(access, updated);
    assert.equal(next.users[1], updated);
    assert.equal(next.users[0], base);
  });

  it('leaves the list as is for an unknown id', () => {
    assert.deepEqual(withApproved(access, 'nope', true).users, access.users);
    assert.deepEqual(withUser(access, { ...base, id: 'nope' }).users, access.users);
  });
});

describe('errorDetail', () => {
  it("returns the server's detail from an API error", () => {
    const err = Object.assign(new Error('Conflict'), {
      detail: 'All seats are taken. Raise MAX_USERS or turn off another account first.',
    });
    assert.equal(errorDetail(err), 'All seats are taken. Raise MAX_USERS or turn off another account first.');
  });

  it('is null when there is no usable detail', () => {
    assert.equal(errorDetail(new Error('boom')), null);
    assert.equal(errorDetail(Object.assign(new Error('x'), { detail: '' })), null);
    assert.equal(errorDetail(Object.assign(new Error('x'), { detail: 42 })), null);
    assert.equal(errorDetail('nope'), null);
    assert.equal(errorDetail(null), null);
  });
});
