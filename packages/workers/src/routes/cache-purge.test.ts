import { signHmacIdentity } from "@noname/auth";
import { slugCachePurgeRoute } from "@noname/contracts";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { getCached, setCache, slugCacheKey } from "../cache";
import type { Env } from "../types";
import { createCachePurgeRoutes } from "./cache-purge";

const SECRET = "test-worker-secret";

function edge() {
  const stored = new Map<string, string>();
  const deleted: string[] = [];
  const env = {
    WORKER_SERVER_SECRET: SECRET,
    KV: {
      get: async (key: string) => stored.get(key) ?? null,
      put: async (key: string, value: string) => {
        stored.set(key, value);
      },
      delete: async (key: string) => {
        deleted.push(key);
        stored.delete(key);
      },
    },
  } as unknown as Env;
  const app = new Hono<{ Bindings: Env }>();
  app.route("/", createCachePurgeRoutes());
  return { app, env, deleted, stored };
}

async function systemHeaders(secret = SECRET): Promise<Record<string, string>> {
  return signHmacIdentity({ orgId: "", userId: "", role: "" }, secret);
}

function post(headers: Record<string, string>, body: unknown) {
  return {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  };
}

describe("POST /internal/cache/slug-invalidate", () => {
  it("purges both the old and the new slug key, in KV and in isolate memory", async () => {
    const { app, env, deleted } = edge();
    // A warm entry is what makes the bug real: after the rename the old host must not keep resolving.
    await setCache(env, slugCacheKey("old-site"), { orgId: "org-1" }, 300);
    await setCache(env, slugCacheKey("new-site"), { id: "cached" }, 300);

    const response = await app.request(
      slugCachePurgeRoute.path,
      post(await systemHeaders(), { slugs: ["old-site", "new-site"] }),
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ purged: ["slug:old-site", "slug:new-site"] });
    expect(deleted).toEqual(["slug:old-site", "slug:new-site"]);
    // The KV delete alone would leave the isolate answering from memory for the rest of the TTL.
    expect(await getCached(env, slugCacheKey("old-site"))).toBeNull();
    expect(await getCached(env, slugCacheKey("new-site"))).toBeNull();
  });

  it("normalizes the slug before deriving the key, so the caller cannot miss the entry", async () => {
    const { app, env, deleted } = edge();

    const response = await app.request(
      slugCachePurgeRoute.path,
      post(await systemHeaders(), { slugs: ["  Old-Site "] }),
      env,
    );

    expect(response.status).toBe(200);
    expect(deleted).toEqual(["slug:old-site"]);
  });

  it("refuses an unsigned request", async () => {
    const { app, env, deleted } = edge();

    const response = await app.request(
      slugCachePurgeRoute.path,
      post({}, { slugs: ["old-site"] }),
      env,
    );

    expect(response.status).toBe(401);
    expect(deleted).toEqual([]);
  });

  it("refuses a captured user signature: only the API's system identity may purge", async () => {
    const { app, env, deleted } = edge();
    const userHeads = await signHmacIdentity(
      { orgId: "org-1", userId: "user-1", role: "admin" },
      SECRET,
    );

    const response = await app.request(
      slugCachePurgeRoute.path,
      post(userHeads, { slugs: ["old-site"] }),
      env,
    );

    expect(response.status).toBe(403);
    expect(deleted).toEqual([]);
  });

  it("refuses a signature made with a different secret", async () => {
    const { app, env } = edge();

    const response = await app.request(
      slugCachePurgeRoute.path,
      post(await systemHeaders("another-secret"), { slugs: ["old-site"] }),
      env,
    );

    expect(response.status).toBe(401);
  });

  it("refuses a value that is not a store slug instead of deleting an arbitrary key", async () => {
    const { app, env, deleted } = edge();

    const response = await app.request(
      slugCachePurgeRoute.path,
      post(await systemHeaders(), { slugs: ["../secrets"] }),
      env,
    );

    expect(response.status).toBe(400);
    expect(deleted).toEqual([]);
  });

  it("answers 503 rather than accepting a purge when no secret is configured", async () => {
    const { app, deleted } = edge();
    const env = { KV: { delete: async () => undefined } } as unknown as Env;

    const response = await app.request(
      slugCachePurgeRoute.path,
      post(await systemHeaders(), { slugs: ["old-site"] }),
      env,
    );

    expect(response.status).toBe(503);
    expect(deleted).toEqual([]);
  });

  it("reports a KV failure instead of claiming the key was purged", async () => {
    const { app, env } = edge();
    const failing = {
      ...env,
      KV: {
        ...env.KV,
        delete: async () => {
          throw new Error("KV unavailable");
        },
      },
    } as unknown as Env;

    const response = await app.request(
      slugCachePurgeRoute.path,
      post(await systemHeaders(), { slugs: ["old-site"] }),
      failing,
    );

    expect(response.status).toBe(502);
  });
});
