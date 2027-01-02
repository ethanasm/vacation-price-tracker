import { forgetForms } from "@/lib/trip-form-store";
import { forgetWaysBack, keepWayBack, passWayBack, wayBackFrom } from "@/lib/way-back";

const MAP = "https://pinpoints.ethanasm.me/?fly=BOS";

beforeEach(forgetWaysBack);
afterEach(() => jest.restoreAllMocks());

it("leads back to the map, and hands it on", () => {
  keepWayBack("draft", MAP);
  passWayBack("draft", "trip");
  passWayBack("other", "plain");
  passWayBack(null, "plain");
  expect(wayBackFrom("trip")).toBe(MAP);
  expect(wayBackFrom("plain")).toBeNull();
  keepWayBack("trip", `${MAP}~DEN`);
  expect(wayBackFrom("trip")).toBe(`${MAP}~DEN`);
});

it("keeps the newest twenty, and nothing once signed out", () => {
  for (let n = 0; n <= 20; n++) keepWayBack(`t${n}`, MAP);
  expect(wayBackFrom("t0")).toBeNull();
  expect(wayBackFrom("t1")).toBe(MAP);
  forgetForms();
  expect(localStorage.length).toBe(0);
});

it("leads nowhere but to Pinpoints", () => {
  for (const back of ["https://pinpoints.ethanasm.me.evil.example/", "javascript:alert(1)", "http://pinpoints.ethanasm.me/", ""]) {
    keepWayBack("t", back);
    expect(wayBackFrom("t")).toBeNull();
  }
  for (const text of ["{not json", "{}", "null", "[1,null]"]) {
    localStorage.setItem("vpt:way-back", text);
    expect(wayBackFrom("t")).toBeNull();
  }
});

it("lives without storage", () => {
  for (const name of ["getItem", "setItem", "removeItem"] as const)
    jest.spyOn(Storage.prototype, name).mockImplementation(() => {
      throw new Error("blocked");
    });
  keepWayBack("t", MAP);
  expect(wayBackFrom("t")).toBe(MAP);
  forgetWaysBack();
  expect(wayBackFrom("t")).toBeNull();
});
