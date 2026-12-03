import { describe, expect, it } from "vitest";
import { parseContentRef, resolveSpecWithState } from "./resolve-spec";

describe("parseContentRef", () => {
  it("parses type:id", () => {
    expect(parseContentRef("product:abc-123")).toEqual({ type: "product", id: "abc-123" });
  });

  it("rejects invalid refs", () => {
    expect(parseContentRef("product")).toBeNull();
    expect(parseContentRef(":id")).toBeNull();
  });
});

describe("resolveSpecWithState", () => {
  it("resolves $state bindings in element props", () => {
    const spec = {
      root: "card",
      elements: {
        card: {
          type: "ProductCard",
          props: {
            title: { $state: "title" },
            price: { $state: "price" },
            productId: "static-id",
          },
        },
      },
    };

    const resolved = resolveSpecWithState(spec, { title: "Blue Sneakers", price: 99.99 });

    expect(resolved.elements).toEqual({
      card: {
        type: "ProductCard",
        props: {
          title: "Blue Sneakers",
          price: 99.99,
          productId: "static-id",
        },
      },
    });
  });
});

describe("resolveSpecWithState and item scope", () => {
  it("leaves item-scoped props untouched, because the server has no repeat scope to read", () => {
    // The regression: resolving {$item} server-side turned it into undefined and the layout object dropped the key, so the client received a card with labels only (SRV-C-03).
    const spec = {
      root: "grid",
      elements: {
        grid: { type: "ProductGrid", props: { gap: 20 }, children: ["card"] },
        card: {
          type: "ProductCard",
          props: {
            productId: { $item: "productId" },
            title: { $item: "title" },
            price: { $item: "price" },
            addToCart: "Add to Cart",
          },
        },
      },
    };

    const resolved = resolveSpecWithState(spec, { title: "Blue Sneakers" });
    const card = (resolved.elements as Record<string, { props: Record<string, unknown> }>).card;

    expect(card.props.price).toEqual({ $item: "price" });
    expect(card.props.title).toEqual({ $item: "title" });
    expect(card.props.addToCart).toBe("Add to Cart");
  });

  it("still resolves ordinary $state props, which is what the resolver exists for", () => {
    const spec = {
      root: "root",
      elements: { root: { type: "TextBase", props: { content: { $state: "title" } } } },
    };

    const resolved = resolveSpecWithState(spec, { title: "Resolved title" });
    const root = (resolved.elements as Record<string, { props: Record<string, unknown> }>).root;

    expect(root.props.content).toBe("Resolved title");
  });
});
