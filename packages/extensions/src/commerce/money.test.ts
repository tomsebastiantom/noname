import { describe, expect, it } from "vitest";
import { currencyExponent, fromMinorUnits, toMinorUnits } from "./money";
import { formatMinorAmount } from "./product-catalog";

/**
 * VER-07: the client had two conversions of its own — `formatMinorAmount` re-derived the exponent with `Intl` and
 * divided inline, while the cart totals carried a second copy. A displayed amount and a computed one could disagree.
 */
describe("one money conversion", () => {
  it("takes the exponent from the currency", () => {
    expect(currencyExponent("CAD")).toBe(2);
    expect(currencyExponent("jpy")).toBe(0);
    expect(currencyExponent("KWD")).toBe(3);
    expect(() => currencyExponent("dollars")).toThrow(/ISO-4217/);
  });

  it("round-trips minor units through major units exactly", () => {
    for (const [amount, currency] of [
      [1234, "CAD"],
      [1234, "JPY"],
      [12345, "KWD"],
    ] as const) {
      const major = fromMinorUnits(amount, currency);
      expect(toMinorUnits(major, currency)).toBe(amount);
    }
  });

  it("refuses a price with more precision than the currency allows", () => {
    expect(toMinorUnits("12.499", "CAD")).toBeNull();
    expect(toMinorUnits("12.499", "KWD")).toBe(12499);
    expect(toMinorUnits("12.5", "JPY")).toBeNull();
  });

  it("formats through the same conversion it computes with", () => {
    // `formatMinorAmount` used to divide by its own Intl-derived exponent.
    expect(formatMinorAmount(1234, "CAD", undefined, "en-CA")).toContain("12.34");
    expect(formatMinorAmount(1234, "JPY", 0, "en-US")).toContain("1,234");
    expect(formatMinorAmount(12345, "KWD", 3, "en-US")).toContain("12.345");
    // An amount that is not an integer in minor units is not silently rounded for display.
    expect(formatMinorAmount(12.5, "CAD")).toBe("—");
  });
});
