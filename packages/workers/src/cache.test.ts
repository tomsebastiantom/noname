import { describe, expect, it } from "vitest";
import { botSchemaCacheKey, memCacheSize, normalizePath, setCache } from "./cache";
import type { Env } from "./types";

describe("bot schema cache key (WRK-03)", () => {
  it("contains no request text and has a fixed shape", async () => {
    const key = await botSchemaCacheKey("Site One", "/products/sku-1");

    expect(key).toMatch(/^bot-schema:[0-9a-f]{16}:[0-9a-f]{16}$/);
    expect(key).not.toContain("products");
    expect(key).not.toContain("site one");
  });

  it("normalizes queries, fragments and trailing slashes without folding path case", async () => {
    const canonical = await botSchemaCacheKey("site-1", "/products/sku-1");

    expect(await botSchemaCacheKey("site-1", "/products/sku-1/")).toBe(canonical);
    expect(await botSchemaCacheKey("SITE-1", "/products/sku-1?utm=1#top")).toBe(canonical);
    expect(await botSchemaCacheKey("site-1", "/Products/SKU-1/")).not.toBe(canonical);
  });

  it("keeps different pages and sites distinct", async () => {
    const a = await botSchemaCacheKey("site-1", "/a");
    const b = await botSchemaCacheKey("site-1", "/b");
    const c = await botSchemaCacheKey("site-2", "/a");

    expect(new Set([a, b, c]).size).toBe(3);
  });

  it("BOUNDS the key length regardless of input", async () => {
    const long = `/${"segment/".repeat(200)}`;
    const key = await botSchemaCacheKey("site-1", long);

    // The old key embedded the pathname, so key length grew with the request.
    expect(key.length).toBeLessThan(80);
  });
});

describe("normalizePath", () => {
  it("keeps the root and collapses duplicates", () => {
    expect(normalizePath("/")).toBe("/");
    expect(normalizePath("//products//sku-1//")).toBe("/products/sku-1");
    expect(normalizePath("/Products/SKU-1/")).toBe("/Products/SKU-1");
  });
});

describe("isolate memory bound", () => {
  it("never grows past its ceiling", async () => {
    const env = { KV: { put: async () => undefined, get: async () => null } } as unknown as Env;

    for (let i = 0; i < 700; i++) await setCache(env, `k-${i}`, { i }, 60);

    expect(memCacheSize()).toBeLessThanOrEqual(500);
  });
});
