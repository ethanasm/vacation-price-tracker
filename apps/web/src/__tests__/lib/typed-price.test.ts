import { readPrice } from "@/lib/typed-price";

describe("readPrice", () => {
  it.each([
    ["185,25", 185.25],
    ["185,5", 185.5],
    ["$1,850.25", 1850.25],
    ["1,850", 1850],
    ["1,234,567", 1234567],
    ["0", 0],
  ])("reads %p as %p", (text, price) => {
    expect(readPrice(text)).toBe(price);
  });

  it.each(["", "-5", "abc", "12.", "1.234", "1.850,25", "1,850,25", "1,85,25", "12,3456", "12abc"])("finds no price in %p", (text) => {
    expect(readPrice(text)).toBeNull();
  });
});
