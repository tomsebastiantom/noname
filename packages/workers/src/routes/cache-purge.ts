import { HMAC_HEADER, HMAC_ISSUED_AT_HEADER, verifyHmacIdentity } from "@noname/auth";
import {
  slugCachePurgeRequestSchema,
  slugCachePurgeRoute,
  slugCachePurgeServiceIdentity,
} from "@noname/contracts";
import { assertValidStoreSlug, normalizeStoreSlug } from "@noname/shared";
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
 * Authenticated by the existing shared worker secret, restricted to the API's **system identity**
 * (a distinct non-empty org/user, so a captured user signature cannot be reused here), and **bound to
 * the request body**: the signed identity's `role` is the SHA-256 of the body, so a captured signature
 * cannot be replayed with a different purge list. Replaying it with the same list inside the 300 s
 * window only repeats an idempotent delete of derived `slug:` keys.
 */

export function createCachePurgeRoutes() {
  const routes = new Hono<{ Bindings: Env }>();

  routes.post(slugCachePurgeRoute.path, async (c) => {
    const secret = c.env.WORKER_SERVER_SECRET;
    // Fail closed. An unauthenticated cache-purge route would let anyone unmask another tenant's
    // storefront resolution, and a missing secret is a misconfiguration, not permission.
    if (!secret) return c.json({ error: "cache invalidation is not configured" }, 503);

    // Read the bytes once: the signature covers their digest, and the parsed form is what the schema
    // validates. Both the HMAC check and the binding must agree on the exact list.
    const rawBody = await c.req.text();
    const digest = await bodyDigest(rawBody);
    const identity = {
      orgId: c.req.header("x-org-id") ?? "",
      userId: c.req.header("x-user-id") ?? "",
      role: c.req.header("x-role") ?? "",
    };
    // Verify the presented credential first (401 when there is none or it is forged), then decide
    // whether this verified principal may purge (403 for a real user identity).
    const verdict = await verifyHmacIdentity(
      identity,
      c.req.header(HMAC_HEADER) ?? "",
      c.req.header(HMAC_ISSUED_AT_HEADER),
      secret,
    );
    if (!verdict.ok)
      return c.json({ error: "Invalid auth signature", reason: verdict.reason }, 401);
    // Only the API's service identity may purge. A real user identity is refused even with a valid
    // signature, which is what makes a captured edge→origin header useless here.
    if (
      identity.orgId !== slugCachePurgeServiceIdentity.orgId ||
      identity.userId !== slugCachePurgeServiceIdentity.userId
    ) {
      return c.json({ error: "Forbidden" }, 403);
    }
    // The signature proves the caller holds the secret for *this* role value; comparing it to the body
    // proves the signature was issued for *this* body. Without it a purge request is replayable with a
    // different slug list for the whole issue window.
    if (identity.role !== digest)
      return c.json({ error: "Signature does not cover this body" }, 401);

    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(rawBody);
    } catch {
      return c.json({ error: "Invalid cache invalidation request" }, 400);
    }
    const parsed = slugCachePurgeRequestSchema.safeParse(parsedBody);
    if (!parsed.success) {
      return c.json({ error: "Invalid cache invalidation request" }, 400);
    }

    const purged: string[] = [];
    for (const raw of parsed.data.slugs) {
      const slug = normalizeStoreSlug(raw);
      // The shared validator, not a local copy of the pattern: the resolver could only ever have
      // written a key for a slug this accepts. A rejected value is the caller's bug, not a key to
      // delete — an unbounded delete surface would be worse than the staleness it fixes.
      try {
        assertValidStoreSlug(slug);
      } catch {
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

async function bodyDigest(body: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  return Array.from(new Uint8Array(hash))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
