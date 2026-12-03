import { describe, expect, it, vi } from "vitest";
import { withParsedProps } from "./parsed-props";

/**
 * CAT-06: the seam that makes every component receive schema-parsed props. A component cannot be registered without it, which is why the test asserts the wrapper's
 * behaviour rather than each component's.
 */
describe("withParsedProps", () => {
  it("hands the component the schema defaults for props the block omitted", () => {
    const seen: unknown[] = [];
    const components = withParsedProps({
      ProductCard: (context: { props?: unknown }) => {
        seen.push(context.props);
        return null;
      },
    });

    components.ProductCard?.({
      props: {
        addToCart: "Add",
        adding: "Adding",
        addedToCart: "Added",
        addFailed: "Failed",
        productId: "sku-1",
        title: "Blue Sneakers",
        price: 9999,
        image: null,
        description: null,
      },
    });

    expect(seen[0]).toMatchObject({ currency: "CAD" });
  });

  it("still renders a block whose props are invalid, and reports it", () => {
    const component = vi.fn((_context: { props?: unknown }) => null);
    const report = vi.fn();
    const wrapped = withParsedProps({ ProductCard: component }, report);

    // A half-filled block is a content defect to fix, not a reason to blank the page.
    wrapped.ProductCard?.({ props: { productId: "sku-1" } });

    expect(component).toHaveBeenCalled();
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ type: "ProductCard" }));
    expect(report.mock.calls[0]?.[0].parsed.ok).toBe(false);
  });

  it("does not crash on a type the catalogue does not know", () => {
    const component = vi.fn((_context: { props?: unknown }) => null);
    const wrapped = withParsedProps({ SomethingNew: component });

    expect(() => wrapped.SomethingNew?.({ props: {} })).not.toThrow();
    expect(component).toHaveBeenCalled();
  });
});
