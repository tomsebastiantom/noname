import { HMAC_HEADER, HMAC_ISSUED_AT_HEADER, verifyHmacIdentity } from "@noname/auth";
import { slugCachePurgeRequestSchema, slugCachePurgeRoute } from "@noname/contracts";
import { normalizeStoreSlug } from "@noname/shared";
import { Hono } from "hono";
import { forgetCached, slugCacheKey } from "../cache";
import { logInfrastructure } from "../request-context";
import type { Env } from "../types";

/**
 * The API's one cache-invalidation entry point at the edge.
 *
 * A tenant rename has to invalidate `slug:<old>` (which still resolves the old host to this org) and
 * `slug:<new>` (which may hold a negative miss from a visitor who tried the host before the rename).
 * The process that knows *why* is the API; the process that owns *where* is the worker. So the caller
 * names slugs and this route derives the keys with `slugCacheKey` — the same function `resolveSite`
 * writes them with. Two spellings of a cache key is exactly how invalidation silently stops working.
 *
 * Authenticated by the existing shared worker secret, and restricted to the API's **system identity**
 * (empty org/user/role): a captured edge→origin user signature verifies, but it is not this caller.
 */

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function createCachePurgeRoutes() {
  const routes = new Hono<{ Bindings: Env }>();

  routes.post(slugCachePurgeRoute.path, async (c) => {
    const secret = c.env.WORKER_SERVER_SECRET;
    // Fail closed. An unauthenticated cache-purge route would let anyone unmask another tenant's
    // storefront resolution, and a missing secret is a misconfiguration, not permission.
    if (!secret) return c.json({ error: "cache invalidation is not configured" }, 503);

    const identity = {
      orgId: c.req.header("x-org-id") ?? "",
      userId: c.req.header("x-user-id") ?? "",
      role: c.req.header("x-role") ?? "",
    };
    if (identity.orgId || identity.userId || identity.role) {
      return c.json({ error: "Forbidden" }, 403);
    }

    const verdict = await verifyHmacIdentity(
      identity,
      c.req.header(HMAC_HEADER) ?? "",
      c.req.header(HMAC_ISSUED_AT_HEADER),
      secret,
    );
    if (!verdict.ok)
      return c.json({ error: "Invalid auth signature", reason: verdict.reason }, 401);

    const parsed = slugCachePurgeRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid cache invalidation request" }, 400);
    }

    const purged: string[] = [];
    for (const raw of parsed.data.slugs) {
      const slug = normalizeStoreSlug(raw);
      // Only a canonical store slug can be a `slug:` key. A rejected value is the caller's bug, not a
      // key to delete — an unbounded delete surface would be worse than the staleness it fixes.
      if (!SLUG_PATTERN.test(slug)) {
        return c.json({ error: `Invalid slug: ${raw}` }, 400);
      }
      const key = slugCacheKey(slug);
      try {
        await c.env.KV.delete(key);
      } catch (error) {
        // The API turns a non-2xx into a visible failure. A swallowed delete would report success while
        // the stale key keeps resolving the old host to the old tenant.
        logInfrastructure("cache", "warn", `KV.delete ${key} failed`, error);
        return c.json({ error: "Cache invalidation failed" }, 502);
      }
      forgetCached(key);
      purged.push(key);
    }

    return c.json({ purged }, 200);
  });

  return routes;
}
