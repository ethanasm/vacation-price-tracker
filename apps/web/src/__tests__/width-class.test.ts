import { WIDTH_CLASS, widthClassFor } from "../lib/width-class";

describe("WIDTH_CLASS", () => {
  it("has the four width-class thresholds", () => {
    expect(WIDTH_CLASS).toEqual({ compact: 0, medium: 700, expanded: 1100, wide: 1400 });
  });
});

describe("widthClassFor", () => {
  it.each([
    [0, "compact"],
    [699, "compact"],
    [700, "medium"],
    [1099, "medium"],
    [1100, "expanded"],
    [1399, "expanded"],
    [1400, "wide"],
  ])("maps %i px to %s", (px, expected) => {
    expect(widthClassFor(px)).toBe(expected);
  });
});
