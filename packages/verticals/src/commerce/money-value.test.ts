import { describe, expect, it } from "vitest";
import { money, moneyMajor } from "./money";

/**
 * VER-07: amounts travelled as bare scalars — `amount` beside `amountMinor`, plus a separate currency string and
 * exponent — so a consumer could pair a value with the wrong currency or read the wrong field. `Money` is one value.
 */
describe("money value object", () => {
  it("keeps the minor amount, currency and exponent together", () => {
    expect(money(4200, "CAD")).toEqual({
      amountMinor: 4200,
      currency: "CAD",
      minorUnitExponent: 2,
    });
  });

  it("normalizes the currency and honours an explicit exponent", () => {
    expect(money(1234, "kwd", 3)).toEqual({
      amountMinor: 1234,
      currency: "KWD",
      minorUnitExponent: 3,
    });
  });

  it("rejects a fractional or negative minor amount", () => {
    expect(() => money(10.5, "CAD")).toThrow(/integer/);
    expect(() => money(-1, "CAD")).toThrow(/non-negative/);
    expect(() => money(Number.MAX_SAFE_INTEGER + 2, "CAD")).toThrow(/integer/);
  });

  it("derives the major amount instead of storing it", () => {
    expect(moneyMajor(money(1234, "CAD"))).toBe(12.34);
    expect(moneyMajor(money(1234, "KWD"))).toBe(1.234);
  });
});
