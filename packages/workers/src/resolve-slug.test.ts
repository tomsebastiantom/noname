import { storeSlugFromHost } from "@noname/shared";
import { describe, expect, it, vi } from "vitest";
import { forgetCached, slugCacheKey } from "./cache";
import { resolveSite } from "./resolve-slug";
import type { Env } from "./types";

describe("storeSlugFromHost", () => {
  it("parses slug from subdomain host", () => {
    expect(storeSlugFromHost("yogastore.localhost:5173")).toBe("yogastore");
  });

  it("returns null for bare localhost", () => {
    expect(storeSlugFromHost("localhost:5173")).toBeNull();
  });
});

describe("resolveSite", () => {
  // The outage paths below log by design (scope `resolve-slug`, "not caching, will retry"). Silence them
  // so a green run stays clean, and assert the line where the log is the contract.
  const silenceWarn = () => vi.spyOn(console, "warn").mockImplementation(() => undefined);

  it("uses KV cache when present", async () => {
    const env = {
      API_ORIGIN: "http://localhost:3000",
      KV: {
        get: vi.fn(async () => ({ orgId: "cached-org", slug: "yogastore", servable: true })),
        put: vi.fn(),
      },
    } as unknown as Env;

    await expect(resolveSite(env, "yogastore")).resolves.toEqual({
      kind: "found",
      orgId: "cached-org",
      servable: true,
    });
  });

  it("fetches from API on cache miss and writes KV", async () => {
    const put = vi.fn();
    const env = {
      API_ORIGIN: "http://localhost:3000",
      WORKER_SERVER_SECRET: "test-secret",
      KV: {
        get: vi.fn(async () => null),
        put,
      },
    } as unknown as Env;

    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      Response.json({ data: { orgId: "org-from-api", slug: "yogastore", servable: true } }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(resolveSite(env, "yogastore")).resolves.toEqual({
      kind: "found",
      orgId: "org-from-api",
      servable: true,
    });
    expect(put).toHaveBeenCalled();

    // Internal edge→API calls must carry the same HMAC signature as proxy traffic.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined;
    const headers = new Headers(init?.headers);
    expect(headers.get("x-auth-hmac")).toBeTruthy();

    vi.unstubAllGlobals();
  });

  it("reports an unreachable origin as unavailable, without caching", async () => {
    // Regression: this await was unguarded, so an origin outage threw out of the
    // worker and killed the wrangler dev process instead of degrading.
    const warnSpy = silenceWarn();
    const put = vi.fn();
    const env = {
      API_ORIGIN: "http://localhost:3000",
      WORKER_SERVER_SECRET: "test-secret",
      KV: { get: vi.fn(async () => null), put },
    } as unknown as Env;

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("Network connection lost");
      }),
    );

    await expect(resolveSite(env, "unreachable-store")).resolves.toMatchObject({
      kind: "unavailable",
      failure: { code: "origin_unavailable" },
    });
    // A transient outage must not be negative-cached, or the next request would
    // serve a stale miss for the full window after the origin recovered.
    expect(put).not.toHaveBeenCalled();
    expect(String(warnSpy.mock.calls[0]?.[0])).toContain('"scope":"resolve-slug"');

    warnSpy.mockRestore();
    vi.unstubAllGlobals();
  });

  it("reports a 5xx as unavailable rather than as an unknown tenant", async () => {
    // This is the distinction WRK-07 was missing: "no such store" and "the API is down" used to be the same null.
    const warnSpy = silenceWarn();
    const put = vi.fn();
    const env = {
      API_ORIGIN: "http://localhost:3000",
      WORKER_SERVER_SECRET: "test-secret",
      KV: { get: vi.fn(async () => null), put },
    } as unknown as Env;

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("boom", { status: 503 })),
    );

    await expect(resolveSite(env, "origin-outage-store")).resolves.toMatchObject({
      kind: "unavailable",
      failure: { code: "origin_unavailable" },
    });
    expect(put).not.toHaveBeenCalled();
    expect(String(warnSpy.mock.calls[0]?.[0])).toContain('"scope":"resolve-slug"');

    warnSpy.mockRestore();
    vi.unstubAllGlobals();
  });

  it("negative-caches a definitive 404 miss", async () => {
    const put = vi.fn();
    const env = {
      API_ORIGIN: "http://localhost:3000",
      WORKER_SERVER_SECRET: "test-secret",
      KV: { get: vi.fn(async () => null), put },
    } as unknown as Env;

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("nope", { status: 404 })),
    );

    await expect(resolveSite(env, "no-such-store")).resolves.toEqual({ kind: "missing" });
    expect(put).toHaveBeenCalled();

    vi.unstubAllGlobals();
  });

  it("does not cache a non-servable tenant, so becoming ready is visible on the next request", async () => {
    const put = vi.fn();
    const env = {
      API_ORIGIN: "http://localhost:3000",
      WORKER_SERVER_SECRET: "test-secret",
      KV: { get: vi.fn(async () => null), put },
    } as unknown as Env;

    // First request: directory is ready but the explicit default is not configured yet.
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          data: { orgId: "org-1", slug: "not-ready-yet", servable: false },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          data: { orgId: "org-1", slug: "not-ready-yet", servable: true },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    await expect(resolveSite(env, "not-ready-yet")).resolves.toEqual({
      kind: "found",
      orgId: "org-1",
      servable: false,
    });
    // The org id is still resolved (proxy/admin keep working), but the negative readiness is not cached.
    expect(put).not.toHaveBeenCalled();

    await expect(resolveSite(env, "not-ready-yet")).resolves.toEqual({
      kind: "found",
      orgId: "org-1",
      servable: true,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(put).toHaveBeenCalledTimes(1);

    vi.unstubAllGlobals();
  });

  it("re-resolves a cached entry that cannot vouch for readiness instead of trusting it", async () => {
    const put = vi.fn();
    const kvGet = vi.fn();
    const env = {
      API_ORIGIN: "http://localhost:3000",
      WORKER_SERVER_SECRET: "test-secret",
      KV: { get: kvGet, put },
    } as unknown as Env;
    const fetchMock = vi.fn(async () =>
      Response.json({ data: { orgId: "org-fresh", slug: "legacy-cache", servable: true } }),
    );
    vi.stubGlobal("fetch", fetchMock);

    // A pre-readiness cache entry (no `servable`) or a negative one is not trusted.
    for (const cached of [
      { orgId: "org-old", slug: "legacy-cache" },
      { orgId: "org-old", slug: "legacy-cache", servable: false },
    ]) {
      forgetCached(slugCacheKey("legacy-cache"));
      fetchMock.mockClear();
      kvGet.mockResolvedValueOnce(cached);
      await expect(resolveSite(env, "legacy-cache")).resolves.toEqual({
        kind: "found",
        orgId: "org-fresh",
        servable: true,
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }

    vi.unstubAllGlobals();
  });
});
