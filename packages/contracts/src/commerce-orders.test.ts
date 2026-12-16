import { describe, expect, it } from "vitest";
import { orderPageSchema } from "./commerce-orders";

describe("commerce order page contract", () => {
  it("uses the shared strict items/nextCursor page", () => {
    const page = { items: [], nextCursor: null };
    expect(orderPageSchema.parse(page)).toEqual(page);
    expect(orderPageSchema.safeParse({ items: [], nextCursor: null, total: 0 }).success).toBe(
      false,
    );
    expect(orderPageSchema.safeParse({ items: [], nextCursor: null, hasMore: false }).success).toBe(
      false,
    );
    expect(orderPageSchema.safeParse([]).success).toBe(false);
  });
});
