import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * WRK-09: deletions left their names behind — a tombstone module, two identical aliases, a module that only
 * re-exported, dead cache-header writes and a redundant re-export. The guard lives in the server package because
 * the worker package has no Node types.
 */
describe("edge surface after deletions", () => {
  const root = new URL("../../workers/src/", import.meta.url);

  it("has no tombstone renderer module", () => {
    expect(existsSync(new URL("renderer.ts", root))).toBe(false);
  });

  it("has no alias/re-export modules left behind", () => {
    expect(existsSync(new URL("routes/public-routes.ts", root))).toBe(false);
    const resolveSlug = readFileSync(new URL("resolve-slug.ts", root), "utf8");
    expect(resolveSlug).not.toMatch(/export \{ storeSlugFromHost \}/);
  });

  it("has one cache lifetime rather than two equal constants", () => {
    const cache = readFileSync(new URL("cache.ts", root), "utf8");
    expect(cache).not.toMatch(/MISS_CACHE_TTL/);
    expect(cache.match(/CACHE_TTL = 60/g) ?? []).toHaveLength(1);
  });

  it("does not set headers on a context whose raw Response wins", () => {
    const storefront = readFileSync(new URL("routes/storefront.ts", root), "utf8");
    expect(storefront).not.toMatch(/c\.header\("Cache-Control", "public", max-age: 300"\)/);
    expect(storefront).not.toMatch(/c\.header\("Vary", "User-Agent"\)/);
  });
});
