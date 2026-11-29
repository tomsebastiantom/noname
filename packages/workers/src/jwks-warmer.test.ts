import { describe, expect, it, vi } from "vitest";
import { createJwksWarmer } from "./jwks-cache";

function warmer() {
  const fetchJwks = vi.fn(async () => ({ keys: [{ kid: "k1" }] }));
  const importKeys = vi.fn(async () => undefined);
  return { fetchJwks, importKeys, warmer: createJwksWarmer({ fetchJwks, importKeys }) };
}

describe("createJwksWarmer", () => {
  it("fetches and imports an issuer's keys once, no matter how many requests warm it", async () => {
    const { fetchJwks, importKeys, warmer: w } = warmer();
    const env = {} as never;

    await w.warm(env, "https://idp.test");
    await w.warm(env, "https://idp.test");
    await w.warm(env, "https://idp.test");

    expect(fetchJwks).toHaveBeenCalledTimes(1);
    expect(importKeys).toHaveBeenCalledTimes(1);
    expect(w.warmedIssuers().has("https://idp.test")).toBe(true);
  });

  it("warms each issuer independently", async () => {
    const { fetchJwks, warmer: w } = warmer();
    const env = {} as never;

    await w.warm(env, "https://a.test");
    await w.warm(env, "https://b.test");

    expect(fetchJwks).toHaveBeenCalledTimes(2);
    expect(w.warmedIssuers()).toEqual(new Set(["https://a.test", "https://b.test"]));
  });

  it("refetches after forget, which is how a stale key set is recovered", async () => {
    const { fetchJwks, warmer: w } = warmer();
    const env = {} as never;

    await w.warm(env, "https://idp.test");
    w.forget("https://idp.test");
    await w.warm(env, "https://idp.test");

    expect(fetchJwks).toHaveBeenCalledTimes(2);
  });

  it("does not mark an issuer warmed when the fetch fails", async () => {
    const fetchJwks = vi.fn(async () => {
      throw new Error("jwks unreachable");
    });
    const w = createJwksWarmer({ fetchJwks, importKeys: vi.fn() });

    await expect(w.warm({} as never, "https://idp.test")).rejects.toThrow(/unreachable/);
    expect(w.warmedIssuers().size).toBe(0);
  });
});
