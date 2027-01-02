import { clearDraft } from "../../lib/clear-draft";

it("drops the draft, and lets someone leave though it can't", async () => {
  const discard = jest.fn(async () => undefined);
  await clearDraft({ current: async () => ({ trip_id: "d1" }), discard });
  await clearDraft({ current: async () => null, discard });
  await clearDraft({ current: () => Promise.reject(new Error("offline")), discard });
  await clearDraft({ current: () => new Promise(() => undefined), discard }, 5);
  expect(discard.mock.calls).toEqual([["d1"]]);
});
