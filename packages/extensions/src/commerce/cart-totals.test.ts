import { describe, expect, it } from "vitest";
import { cartTotal, currencyExponent, toMinorUnits } from "./cart-totals";

/**
 * EXT-12: the cart total was computed inline in a component as `sum + (price ?? 0) * quantity` — floating-point
 * money, an unpriced product silently treated as free, and no test able to reach it.
 */
const prices: Record<string, { price: number | string }> = {
  a: { price: 12.5 },
  b: { price: "3.25" },
  c: { price: "0.1" },
  d: { price: "0.2" },
};

describe("cart totals", () => {
  it("accumulates exact minor units instead of floating-point major units", () => {
    // 0.1 + 0.2 in floats is 0.30000000000000004; in minor units it is exactly 30.
    const result = cartTotal(
      [
        { productId: "c", quantity: 1 },
        { productId: "d", quantity: 1 },
      ],
      (id) => prices[id],
      "CAD",
    );

    expect(result.totalMinor).toBe(30);
    expect(result.total).toBe(0.3);
  });

  it("multiplies by quantity per line", () => {
    const result = cartTotal(
      [
        { productId: "a", quantity: 2 },
        { productId: "b", quantity: 1 },
      ],
      (id) => prices[id],
      "CAD",
    );

    expect(result.totalMinor).toBe(2825);
    expect(result.total).toBe(28.25);
  });

  it("reports an unpriced line instead of treating it as free", () => {
    const result = cartTotal(
      [
        { productId: "a", quantity: 1 },
        { productId: "missing", quantity: 3 },
      ],
      (id) => prices[id],
      "CAD",
    );

    expect(result.totalMinor).toBe(1250);
    expect(result.unpriced).toEqual(["missing"]);
  });

  it("refuses a price it cannot represent exactly", () => {
    // Three decimals in a two-decimal currency is a data error, not something to round into a total.
    const result = cartTotal([{ productId: "x", quantity: 1 }], () => ({ price: "12.499" }), "CAD");

    expect(result.totalMinor).toBe(0);
    expect(result.unpriced).toEqual(["x"]);
  });

  it("uses the currency's exponent, not a hard-coded 2", () => {
    // The exponent comes from the currency, not a hard-coded 2: JPY has none, KWD has three.
    expect(currencyExponent("JPY")).toBe(0);
    expect(currencyExponent("KWD")).toBe(3);
    expect(currencyExponent("cad")).toBe(2);
    expect(toMinorUnits("12.5", "CAD")).toBe(1250);
    expect(toMinorUnits("12.499", "CAD")).toBeNull();
    expect(toMinorUnits("twelve", "CAD")).toBeNull();
  });
});
