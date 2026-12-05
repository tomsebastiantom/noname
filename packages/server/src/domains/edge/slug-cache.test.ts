import { verifyHmacIdentity } from "@noname/auth";
import { slugCachePurgeRoute, slugCachePurgeServiceIdentity } from "@noname/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createEdgeSlugCacheFromEnv,
  createHttpSlugCachePurge,
  slugCachePurgeDigest,
  slugCachePurgeEndpointFromEnv,
} from "./slug-cache";

const ENDPOINT = `http://edge.test${slugCachePurgeRoute.path}`;
const SECRET = "s3cret";

function answer(purged: string[], status = 200): Response {
  return new Response(JSON.stringify({ purged }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("edge slug cache port", () => {
  it("derives the endpoint from EDGE_ORIGIN and refuses to guess without it", () => {
    expect(slugCachePurgeEndpointFromEnv({ EDGE_ORIGIN: "http://127.0.0.1:8787/" })).toBe(
      "http://127.0.0.1:8787/internal/cache/slug-invalidate",
    );
    expect(slugCachePurgeEndpointFromEnv({})).toBeNull();
    expect(slugCachePurgeEndpointFromEnv({ EDGE_ORIGIN: "   " })).toBeNull();
  });

  it("posts slugs — never keys — signed as the API's system identity, bound to the body", async () => {
    const request = vi.fn(async () => answer(["slug:old-site", "slug:new-site"]));
    const cache = createHttpSlugCachePurge({ endpoint: ENDPOINT, secret: SECRET, request });

    const purged = await cache.purge(["old-site", "new-site"]);

    expect(purged).toEqual(["slug:old-site", "slug:new-site"]);
    expect(request).toHaveBeenCalledTimes(1);
    const [url, init] = request.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(ENDPOINT);
    expect(init.method).toBe("POST");
    const body = String(init.body);
    expect(JSON.parse(body)).toEqual({ slugs: ["old-site", "new-site"] });
    // The edge derives `slug:<slug>` itself, so the key format has one owner.
    expect(body).not.toContain("slug:");
    const headers = init.headers as Record<string, string>;
    expect(headers["x-org-id"]).toBe(slugCachePurgeServiceIdentity.orgId);
    expect(headers["x-user-id"]).toBe(slugCachePurgeServiceIdentity.userId);
    // The signed role is the SHA-256 of the body: a captured signature cannot be replayed with a
    // different purge list.
    expect(headers["x-role"]).toBe(slugCachePurgeDigest(body));
    expect(headers["x-auth-iat"]).toMatch(/^\d+$/);
    await expect(
      verifyHmacIdentity(
        {
          orgId: headers["x-org-id"] ?? "",
          userId: headers["x-user-id"] ?? "",
          role: headers["x-role"] ?? "",
        },
        headers["x-auth-hmac"] ?? "",
        headers["x-auth-iat"],
        SECRET,
      ),
    ).resolves.toEqual({ ok: true });
  });

  it("deduplicates and drops empties before signing the body", async () => {
    const request = vi.fn(async () => answer(["slug:one"]));
    const cache = createHttpSlugCachePurge({ endpoint: ENDPOINT, secret: SECRET, request });

    await cache.purge(["one", "one", "  ", " one "]);

    const [, init] = request.mock.calls[0] as unknown as [string, RequestInit];
    const body = String(init.body);
    expect(JSON.parse(body)).toEqual({ slugs: ["one"] });
    expect((init.headers as Record<string, string>)["x-role"]).toBe(slugCachePurgeDigest(body));
  });

  it("does not call the edge when there is nothing to purge", async () => {
    const request = vi.fn(async () => answer([]));
    const cache = createHttpSlugCachePurge({ endpoint: ENDPOINT, secret: SECRET, request });

    await expect(cache.purge([])).resolves.toEqual([]);
    expect(request).not.toHaveBeenCalled();
  });

  it("is ready when it can sign, and says so before a caller writes anything", () => {
    const cache = createHttpSlugCachePurge({ endpoint: ENDPOINT, secret: SECRET });
    expect(() => cache.assertReady()).not.toThrow();
  });

  it("turns a non-2xx answer into a visible failure, including the status", async () => {
    const cache = createHttpSlugCachePurge({
      endpoint: ENDPOINT,
      secret: SECRET,
      request: async () => new Response("nope", { status: 502 }),
    });

    await expect(cache.purge(["old-site"])).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      httpStatus: 503,
      details: { status: 502, slugs: ["old-site"] },
    });
  });

  it("turns an unreachable edge into a visible failure", async () => {
    const cache = createHttpSlugCachePurge({
      endpoint: ENDPOINT,
      secret: SECRET,
      request: async () => {
        throw new Error("connect ECONNREFUSED");
      },
    });

    await expect(cache.purge(["old-site"])).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      details: { reason: "connect ECONNREFUSED" },
    });
  });

  it("does not accept a 200 as proof: the keys it reports are the answer", async () => {
    const cache = createHttpSlugCachePurge({
      endpoint: ENDPOINT,
      secret: SECRET,
      request: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
    });

    await expect(cache.purge(["old-site"])).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
    });
  });

  it("treats a 200 that purged nothing as a failed invalidation", async () => {
    const cache = createHttpSlugCachePurge({
      endpoint: ENDPOINT,
      secret: SECRET,
      request: async () => answer([], 200),
    });

    await expect(cache.purge(["old-site"])).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      details: { requested: ["old-site"], reported: [] },
    });
  });

  it("refuses to be constructed without a secret", () => {
    expect(() => createHttpSlugCachePurge({ endpoint: ENDPOINT, secret: "" })).toThrow(
      /WORKER_SERVER_SECRET/,
    );
  });

  it("fails a rename with a named configuration error before it writes when EDGE_ORIGIN is unset", async () => {
    const cache = createEdgeSlugCacheFromEnv({ WORKER_SERVER_SECRET: SECRET });

    expect(() => cache.assertReady()).toThrow(/EDGE_ORIGIN is not set/);
    // The call-time path is closed too, so nothing can slip past assertReady.
    await expect(cache.purge(["old-site"])).rejects.toThrow(/EDGE_ORIGIN is not set/);
  });

  it("fails a rename with a named configuration error before it writes when the secret is unset", () => {
    const cache = createEdgeSlugCacheFromEnv({ EDGE_ORIGIN: "http://127.0.0.1:8787" });

    expect(() => cache.assertReady()).toThrow(/WORKER_SERVER_SECRET is not set/);
  });

  it("uses the HTTP port when the environment is complete", async () => {
    const fetchMock = vi.fn(async () => answer(["slug:old-site"]));
    vi.stubGlobal("fetch", fetchMock);
    const cache = createEdgeSlugCacheFromEnv({
      EDGE_ORIGIN: "http://127.0.0.1:8787",
      WORKER_SERVER_SECRET: SECRET,
    });

    expect(() => cache.assertReady()).not.toThrow();
    await expect(cache.purge(["old-site"])).resolves.toEqual(["slug:old-site"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});
