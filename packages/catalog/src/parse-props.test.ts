import { describe, expect, it } from "vitest";
import { parseComponentProps } from "./parse-props";

/**
 * CAT-06: the schema promises a default and the component must receive it. These cases pin the three outcomes a renderer and a write gate both depend on.
 */
describe("parseComponentProps", () => {
  it("applies the schema default for an omitted prop", () => {
    // ProductCard's `currency` defaults to CAD in the catalogue; a stored block that omits it must still render CAD.
    const parsed = parseComponentProps("ProductCard", {
      addToCart: "Add",
      adding: "Adding",
      addedToCart: "Added",
      addFailed: "Failed",
      productId: "sku-1",
      title: "Blue Sneakers",
      price: 9999,
      image: null,
      description: null,
    });

    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.props.currency).toBe("CAD");
  });

  it("reports an unknown component type instead of throwing, so a renderer can degrade", () => {
    expect(parseComponentProps("NotAComponent", {})).toEqual({ ok: false, reason: "unknown-type" });
  });

  it("reports invalid props rather than silently rendering a half-filled block", () => {
    const parsed = parseComponentProps("ProductCard", { productId: "sku-1" });

    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.reason).toBe("invalid");
  });
});
