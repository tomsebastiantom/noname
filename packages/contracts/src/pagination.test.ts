import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  cursorPageSchema,
  DEFAULT_PAGE_LIMIT,
  MAX_PAGE_CURSOR_LENGTH,
  MAX_PAGE_LIMIT,
  pageQueryFields,
  pageQuerySchema,
} from "./pagination";

describe("shared pagination contract", () => {
  it("uses the shared default and caps a larger valid limit at the endpoint maximum", () => {
    expect(DEFAULT_PAGE_LIMIT).toBe(50);
    expect(MAX_PAGE_LIMIT).toBe(200);

    const schema = pageQuerySchema({ defaultLimit: 25, maxLimit: 100 });
    expect(schema.parse({})).toEqual({ limit: 25 });
    expect(schema.parse({ limit: "25" })).toEqual({ limit: 25 });
    expect(schema.parse({ limit: "500" })).toEqual({ limit: 100 });
    expect(schema.parse({ limit: 500 })).toEqual({ limit: 100 });
  });

  it("never accepts an endpoint maximum above the shared hard cap", () => {
    expect(() => pageQuerySchema({ maxLimit: MAX_PAGE_LIMIT + 1 })).toThrow(RangeError);
    expect(() => pageQuerySchema({ maxLimit: 0 })).toThrow(RangeError);
    expect(() => pageQuerySchema({ defaultLimit: 60, maxLimit: 50 })).toThrow(RangeError);
  });

  it("rejects non-integer, non-positive and empty limits instead of defaulting", () => {
    const schema = pageQuerySchema();
    for (const limit of ["0", "-1", "1.5", "1e2", "abc", "", " 5 ", "0x10"]) {
      const parsed = schema.safeParse({ limit });
      expect(parsed.success, `limit=${JSON.stringify(limit)}`).toBe(false);
      if (!parsed.success) {
        expect(parsed.error.issues[0]?.message).toContain("limit");
      }
    }
    for (const limit of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(schema.safeParse({ limit }).success).toBe(false);
    }
  });

  it("keeps cursor optional but bounded", () => {
    const schema = pageQuerySchema();
    expect(schema.parse({})).toEqual({ limit: 50 });
    expect(schema.parse({ cursor: "pc1.key.body" })).toEqual({
      limit: 50,
      cursor: "pc1.key.body",
    });
    expect(schema.safeParse({ cursor: "" }).success).toBe(false);
    expect(schema.safeParse({ cursor: "x".repeat(MAX_PAGE_CURSOR_LENGTH) }).success).toBe(true);
    expect(schema.safeParse({ cursor: "x".repeat(MAX_PAGE_CURSOR_LENGTH + 1) }).success).toBe(
      false,
    );
  });

  it("spreads into a domain query schema without redefining pagination", () => {
    const schema = z.object({
      ...pageQueryFields({ defaultLimit: 25, maxLimit: 100 }),
      status: z.enum(["failed", "waiting"]).optional(),
    });
    expect(schema.parse({ limit: "500", status: "failed", cursor: "opaque" })).toEqual({
      limit: 100,
      cursor: "opaque",
      status: "failed",
    });
  });

  it("parses exactly items + nextCursor and rejects stale page metadata", () => {
    const row = z.object({ id: z.string() });
    const pageSchema = cursorPageSchema(row);
    expect(pageSchema.parse({ items: [{ id: "a" }], nextCursor: "next" })).toEqual({
      items: [{ id: "a" }],
      nextCursor: "next",
    });
    expect(pageSchema.parse({ items: [], nextCursor: null })).toEqual({
      items: [],
      nextCursor: null,
    });
    expect(pageSchema.safeParse({ items: [] }).success).toBe(false);
    expect(pageSchema.safeParse({ items: [{ id: 1 }], nextCursor: null }).success).toBe(false);
    for (const stale of [
      { total: 12 },
      { hasMore: true },
      { offset: 0 },
      { nextBefore: "x" },
      { nextOffset: 50 },
    ]) {
      expect(
        pageSchema.safeParse({ items: [], nextCursor: null, ...stale }).success,
        JSON.stringify(stale),
      ).toBe(false);
    }
  });

  it("allows typed domain extras beside the page fields through extension", () => {
    const pageSchema = cursorPageSchema(z.object({ id: z.string() })).extend({
      retention: z.number(),
    });
    expect(pageSchema.parse({ items: [], nextCursor: null, retention: 30 })).toEqual({
      items: [],
      nextCursor: null,
      retention: 30,
    });
  });
});
