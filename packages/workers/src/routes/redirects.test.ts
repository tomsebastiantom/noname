import { beforeEach, describe, expect, it, vi } from "vitest";
import { forgetCached, redirectsCacheKey } from "../cache";
import { createRequestContext } from "../request-context";
import type { Env } from "../types";
import { findRedirect, redirectResponse } from "./redirects";

/**
 * The edge's redirect answer (F4 D7 / L44).
 *
 * Three properties are the feature: a matching path answers the configured 301/308 with `Location`, a published rule
 * wins over the storefront at the same path (the storefront test proves the ordering), and a failed lookup is not an
 * error page — it is "no redirect", logged, uncached, so an origin restart does not 5xx a whole site.
 */

const SITE = "yogastore";
const MAP = {
  rules: [
    { from: "/old-home", to: "/", status: 301, enabled: true },
    { from: "/old-about", to: "/about", status: 308, enabled: true },
    { from: "/old-hidden", to: "/hidden", status: 301, enabled: false },
  ],
};

function cacheEnv() {
  const store = new Map<string, unknown>();
  const kv = {
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    put: vi.fn(async (key: string, value: string) => {
      store.set(key, JSON.parse(value) as unknown);
    }),
    delete: vi.fn(async (key: string) => {
      store.delete(key);
    }),
  };
  const env = {
    API_ORIGIN: "http://origin.test",
    WORKER_SERVER_SECRET: "test-secret",
    KV: kv,
  } as unknown as Env;
  return { env, kv, store };
}

function originAnswer(body: unknown, status = 200) {
  return vi.fn(async () => Response.json(body, { status }));
}

beforeEach(() => {
  // The real cache keeps isolate memory between tests; one key per site would otherwise leak an earlier answer.
  for (const site of [SITE, "empty", "down", "drifted"]) {
    forgetCached(redirectsCacheKey(site));
  }
  vi.unstubAllGlobals();
});

describe("redirect lookup", () => {
  it("answers the configured status and target for a matching path", async () => {
    const { env } = cacheEnv();
    vi.stubGlobal("fetch", originAnswer({ data: MAP }));

    await expect(findRedirect(env, SITE, "/old-home")).resolves.toEqual({
      to: "/",
      status: 301,
    });
    await expect(findRedirect(env, SITE, "/old-about")).resolves.toEqual({
      to: "/about",
      status: 308,
    });
  });

  it("does not match a disabled rule, a prefix or a different case", async () => {
    const { env } = cacheEnv();
    vi.stubGlobal("fetch", originAnswer({ data: MAP }));

    await expect(findRedirect(env, SITE, "/old-hidden")).resolves.toBeNull();
    await expect(findRedirect(env, SITE, "/old-home/extra")).resolves.toBeNull();
    await expect(findRedirect(env, SITE, "/OLD-HOME")).resolves.toBeNull();
    await expect(findRedirect(env, SITE, "/products")).resolves.toBeNull();
  });

  it("matches the normalised request path and signature, so a trailing slash is the same page", async () => {
    const { env } = cacheEnv();
    vi.stubGlobal("fetch", originAnswer({ data: MAP }));

    await expect(findRedirect(env, SITE, "/old-home/")).resolves.toEqual({ to: "/", status: 301 });
  });

  it("fetches once per site per TTL: the second request is answered from the cache", async () => {
    const { env, kv } = cacheEnv();
    const fetchMock = originAnswer({ data: MAP });
    vi.stubGlobal("fetch", fetchMock);

    await findRedirect(env, SITE, "/old-home");
    await findRedirect(env, SITE, "/old-about");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(kv.put).toHaveBeenCalledWith(
      redirectsCacheKey(SITE),
      expect.any(String),
      expect.objectContaining({ expirationTtl: expect.any(Number) }),
    );
    // The edge signs the read like every other edge→origin call (the origin may serve only a published map).
    const call = fetchMock.mock.calls[0] as unknown as [string, RequestInit?] | undefined;
    const headers = call?.[1]?.headers as Record<string, string> | undefined;
    expect(headers?.["x-org-id"]).toBeDefined();
  });

  it("caches an empty map for an unknown site instead of refetching it per request", async () => {
    const { env } = cacheEnv();
    const fetchMock = originAnswer({ error: "Unknown site" }, 404);
    vi.stubGlobal("fetch", fetchMock);

    await expect(findRedirect(env, "empty", "/old")).resolves.toBeNull();
    await expect(findRedirect(env, "empty", "/old")).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not cache an origin failure: the next request retries and the page still serves", async () => {
    const { env } = cacheEnv();
    const fetchMock = originAnswer({ error: "boom" }, 503);
    vi.stubGlobal("fetch", fetchMock);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const context = createRequestContext("GET", "/old", { siteId: "down", orgSource: "host" });

    await expect(findRedirect(env, "down", "/old", context)).resolves.toBeNull();
    await expect(findRedirect(env, "down", "/old", context)).resolves.toBeNull();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    // The log line is the contract: an unavailable map must be visible, not silently "no redirects".
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("does not cache a drifted payload, and does not answer it as a redirect", async () => {
    const { env } = cacheEnv();
    const drifted = { data: { rules: [{ from: "/a", to: "https://evil.example", status: 301 }] } };
    const fetchMock = originAnswer(drifted);
    vi.stubGlobal("fetch", fetchMock);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(findRedirect(env, "drifted", "/a")).resolves.toBeNull();
    await expect(findRedirect(env, "drifted", "/a")).resolves.toBeNull();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it("survives a network failure without throwing out of the request", async () => {
    const { env } = cacheEnv();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network down");
      }),
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(findRedirect(env, "down", "/old")).resolves.toBeNull();
    warn.mockRestore();
  });
});

describe("the redirect answer", () => {
  it("carries the configured status, a same-origin Location and the observability header", async () => {
    const response = redirectResponse({ to: "/new", status: 308 });
    expect(response.status).toBe(308);
    expect(response.headers.get("Location")).toBe("/new");
    expect(response.headers.get("x-noname-redirect")).toBe("hit");
    // Permanent for the route, but the map is editable: the browser must re-ask after a correction.
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });
});
