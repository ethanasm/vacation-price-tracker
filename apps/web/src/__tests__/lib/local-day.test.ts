import { localDayKey } from "../../lib/local-day";

// A check at 5:20 PM on Dec 13 in California is stored at 01:20 UTC on Dec 14.
// Moments are shown in the viewer's own day; plain dates never shift.
describe("localDayKey", () => {
  it("puts 2026-12-14T01:20:00Z on Dec 13 in America/Los_Angeles", () => {
    expect(localDayKey("2026-12-14T01:20:00Z", "America/Los_Angeles")).toBe("2026-12-13");
    expect(localDayKey("2026-12-14T01:20:00+00:00", "America/Los_Angeles")).toBe("2026-12-13");
    expect(localDayKey("2026-12-14T01:20:00Z", "UTC")).toBe("2026-12-14");
    expect(localDayKey("2026-12-14T01:20:00Z", "Asia/Tokyo")).toBe("2026-12-14");
  });

  it("reads a timestamp without an offset as UTC, as the API stores it", () => {
    expect(localDayKey("2026-12-14T01:20:00", "America/Los_Angeles")).toBe("2026-12-13");
    expect(localDayKey("2026-12-14T01:20:00.123456", "America/Los_Angeles")).toBe("2026-12-13");
  });

  it("uses the viewer's zone by default", () => {
    // Built from local clock parts, so the expected day holds in any zone; in a
    // zone west of UTC the late one is already tomorrow in UTC, east of UTC the
    // early one is still yesterday.
    expect(localDayKey(new Date(2026, 11, 13, 23, 59).toISOString())).toBe("2026-12-13");
    expect(localDayKey(new Date(2026, 11, 13, 0, 1).toISOString())).toBe("2026-12-13");
  });

  it("keeps a plain date as it is and gives empty for junk", () => {
    expect(localDayKey("2027-05-04", "Pacific/Kiritimati")).toBe("2027-05-04");
    expect(localDayKey("garbage")).toBe("");
    expect(localDayKey("")).toBe("");
    expect(localDayKey(null)).toBe("");
    expect(localDayKey(undefined)).toBe("");
  });
});
