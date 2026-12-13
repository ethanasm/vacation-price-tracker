import {
  accessBadges,
  errorDetail,
  seatsSummary,
  spendText,
  usd,
  withApproved,
  withUser,
} from "../../lib/user-access";

const base = {
  id: "u1",
  email: "a@b.com",
  approved: true,
  admitted: true,
  exempt: false,
  is_admin: false,
  created_at: "2026-12-01T00:00:00Z",
  spent_today_usd: 0.12 as number | null,
  hit_cap_today: false,
};

describe("usd", () => {
  it("shows dollars and cents", () => {
    expect(usd(0.5)).toBe("$0.50");
    expect(usd(0)).toBe("$0.00");
    expect(usd(1.254)).toBe("$1.25");
    expect(usd(12)).toBe("$12.00");
  });
});

describe("seatsSummary", () => {
  it("gives seats, cap and total spend", () => {
    expect(seatsSummary({ seats_used: 3, max_users: 10, cap_usd: 0.5, spent_today_usd: 1.37 })).toBe(
      "3 of 10 seats used. Cap $0.50 per user per day. Spent today: $1.37."
    );
  });

  it("leaves the spend sentence out when spend cannot be read", () => {
    expect(seatsSummary({ seats_used: 1, max_users: 2, cap_usd: 2, spent_today_usd: null })).toBe(
      "1 of 2 seats used. Cap $2.00 per user per day."
    );
  });

  it("keeps a zero spend", () => {
    expect(seatsSummary({ seats_used: 0, max_users: 5, cap_usd: 0.5, spent_today_usd: 0 })).toBe(
      "0 of 5 seats used. Cap $0.50 per user per day. Spent today: $0.00."
    );
  });
});

describe("spendText", () => {
  it("shows spend against the cap", () => {
    expect(spendText(base, 0.5)).toBe("$0.12 of $0.50");
  });

  it("says no cap for an exempt user", () => {
    expect(spendText({ spent_today_usd: 1.25, exempt: true }, 0.5)).toBe("$1.25, no cap");
  });

  it("says when spend cannot be read, exempt or not", () => {
    expect(spendText({ spent_today_usd: null, exempt: false }, 0.5)).toBe("Spend unavailable");
    expect(spendText({ spent_today_usd: null, exempt: true }, 0.5)).toBe("Spend unavailable");
  });
});

describe("accessBadges", () => {
  const labels = (user: Partial<typeof base>, requiresApproval = false) =>
    accessBadges({ ...base, ...user }, requiresApproval).map((badge) => badge.label);

  it("has none for an ordinary approved user", () => {
    expect(labels({})).toEqual([]);
  });

  it("marks admins and exempt users", () => {
    expect(labels({ is_admin: true, exempt: true })).toEqual(["Admin", "No cap"]);
  });

  it("marks a user who hit the cap today or is off the allowlist as holds", () => {
    expect(accessBadges({ ...base, hit_cap_today: true, admitted: false }, false)).toEqual([
      { label: "Hit cap today", tone: "hold" },
      { label: "Not on allowlist", tone: "hold" },
    ]);
  });

  it("says Waiting only when unapproved and the server requires approval", () => {
    expect(labels({ approved: false }, true)).toEqual(["Waiting"]);
    expect(labels({ approved: false }, false)).toEqual([]);
    expect(labels({ approved: true }, true)).toEqual([]);
  });

  it("keeps a fixed order when everything applies", () => {
    expect(
      labels({ is_admin: true, exempt: true, hit_cap_today: true, admitted: false, approved: false }, true)
    ).toEqual(["Admin", "No cap", "Hit cap today", "Not on allowlist", "Waiting"]);
  });
});

describe("list updates", () => {
  const access = {
    users: [base, { ...base, id: "u2", email: "c@d.com", approved: false }],
    cap_usd: 0.5,
  };

  it("withApproved sets one user's switch and leaves the rest", () => {
    const next = withApproved(access, "u2", true);
    expect(next.users.map((user) => user.approved)).toEqual([true, true]);
    expect(next.cap_usd).toBe(0.5);
    // The input is not mutated, so it can serve as the rollback copy.
    expect(access.users[1].approved).toBe(false);
  });

  it("withUser swaps in the server's copy", () => {
    const updated: typeof base = { ...base, id: "u2", email: "c@d.com", approved: true, spent_today_usd: 0.4 };
    const next = withUser(access, updated);
    expect(next.users[1]).toBe(updated);
    expect(next.users[0]).toBe(base);
  });

  it("leaves the list as is for an unknown id", () => {
    expect(withApproved(access, "nope", true).users).toEqual(access.users);
    expect(withUser(access, { ...base, id: "nope" }).users).toEqual(access.users);
  });
});

describe("errorDetail", () => {
  it("returns the server's detail from an API error", () => {
    const err = Object.assign(new Error("Conflict"), {
      detail: "All seats are taken. Raise MAX_USERS or turn off another account first.",
    });
    expect(errorDetail(err)).toBe("All seats are taken. Raise MAX_USERS or turn off another account first.");
  });

  it("is null when there is no usable detail", () => {
    expect(errorDetail(new Error("boom"))).toBeNull();
    expect(errorDetail(Object.assign(new Error("x"), { detail: "" }))).toBeNull();
    expect(errorDetail(Object.assign(new Error("x"), { detail: 42 }))).toBeNull();
    expect(errorDetail("nope")).toBeNull();
    expect(errorDetail(null)).toBeNull();
  });
});
