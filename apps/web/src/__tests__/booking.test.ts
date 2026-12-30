import type { BookingOption, BookingTicket } from "@/lib/api";
import { arrivedLine, checkedLine, moveLine, openedTotal, othersLine, splitOptions } from "@/lib/booking";

const option = (over: Partial<BookingOption> = {}): BookingOption => ({ seller: "United", price: "1324", includes: [], sold_by_airline: true, tracked: false, fits: true, link: "/v1/book/x", name: null, ...over });
const ticket = (options: BookingOption[], last: string | null = "1300"): BookingTicket => ({ ticket_id: null, title: "SFO → LIS", detail: "TP238", last_price: last, options, problem: null });

it("says who the prices are for", () => {
  expect(checkedLine({ kind: "flight", checked_at: "2026-12-30T18:02:00", travelers: 2, tickets: [] })).toBe("Checked at 6:02 PM, for 2 travelers. You book and pay on the seller's site.");
  expect(checkedLine({ kind: "hotel", checked_at: "2026-12-30T18:02:00", travelers: 1, tickets: [] })).toBe("Checked at 6:02 PM, for 1 adult. You book and pay on the seller's site.");
});

it("keeps what the settings leave out apart", () => {
  expect(splitOptions(ticket([option(), option({ fits: false })])).others.length).toBe(1);
  expect(othersLine("flight", 1)).toBe("Show 1 fare your fare settings leave out");
  expect(othersLine("hotel", 2)).toBe("Show 2 prices for fewer guests");
});

it("says how far the tracked price moved", () => {
  expect(moveLine(ticket([option({ tracked: true })]))).toBe("Up $24 since the last check ($1,300)");
  expect(moveLine(ticket([option({ tracked: true, price: "1250.50" })]))).toBe("Down $49.50 since the last check ($1,300)");
  expect(moveLine(ticket([option({ tracked: true })], "1324.00"))).toBe(null);
  expect(moveLine(ticket([option({ tracked: true })], null))).toBe(null);
  expect(moveLine(ticket([option()]))).toBe(null);
});

it("adds up once every ticket was opened", () => {
  expect(openedTotal([ticket([]), ticket([])], { 0: option() })).toBe(null);
  expect(openedTotal([ticket([]), ticket([])], { 0: option(), 1: option({ price: "100.10" }) })).toBe(1424.1);
  expect(openedTotal([], {})).toBe(null);
});

it("says how many prices arrived", () => {
  const found = { kind: "flight" as const, checked_at: "", travelers: 2, tickets: [ticket([option(), option({ fits: false })])] };
  expect(arrivedLine(found)).toBe("1 price found.");
});
