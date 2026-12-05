import { createHash } from "node:crypto";
import { signHmacIdentity } from "@noname/auth";
import {
  slugCachePurgeRoute,
  slugCachePurgeSchema,
  slugCachePurgeServiceIdentity,
} from "@noname/contracts";
import { ServiceUnavailableError } from "../../kernel/errors/domain-error";

/**
 * The API's port for invalidating the edge's `slug:<slug>` cache.
 *
 * The edge resolves a host to an org through KV (`packages/workers/src/resolve-slug.ts`), with a
 * 300 s positive TTL and a 60 s negative entry for a definitive miss (both jittered upward by up to
 * 10 %), so the real convergence bound is ≤330 s / ≤66 s and KV propagation between PoPs is
 * asynchronous. A rename leaves two wrong answers behind: `slug:<old>` still resolves the old host to
 * this org, and `slug:<new>` may hold a miss cached before the tenant claimed it. Both have to go,
 * and only the process that owns the binding can delete them.
 *
 * So the caller names **slugs**; the edge derives the keys with the same `slugCacheKey` its resolver
 * writes them with. The request is authenticated with the shared worker secret as the API's system
 * identity, and the identity's `role` field carries the **SHA-256 of the request body**: the payload
 * is `org:user:role:iat`, so a captured signature is bound to these exact slugs and cannot be
 * replayed with a different purge list. It remains replayable within the 300 s issue window with the
 * same list — an idempotent delete of derived `slug:` keys — which is why the binding is to the body
 * and not to a nonce.
 *
 * Precedent: this is Cloudflare's cache-purge shape (the service that owns the cache exposes a purge
 * API and callers name URLs/tags, not storage keys), Next.js `revalidateTag`, and Varnish `BAN`.
 */
export interface EdgeSlugCache {
  /**
   * Refuse a rename before any state changes when the port cannot work.
   *
   * A `purge()`-only failure would be discovered *after* the settings write, leaving the old host
   * resolving. Composition builds one port in every environment; this is how it says "not configured"
   * where the caller can still answer 503 before writing anything.
   */
  assertReady(): void;
  /** Delete the given slugs' cache entries. Resolves to the keys the edge actually deleted. */
  purge(slugs: readonly string[]): Promise<string[]>;
}

const DEFAULT_TIMEOUT_MS = 5_000;

/**
 * The edge endpoint, from the API's point of view. `null` when `EDGE_ORIGIN` is unset, which is a
 * configuration error a slug change must refuse rather than ignore.
 */
export function slugCachePurgeEndpointFromEnv(env: NodeJS.ProcessEnv = process.env): string | null {
  const origin = env.EDGE_ORIGIN?.trim();
  if (!origin) return null;
  return `${origin.replace(/\/+$/, "")}${slugCachePurgeRoute.path}`;
}

/**
 * The port a deployment gets when it has not configured the edge origin.
 *
 * It exists so composition has one line (`createEdgeSlugCacheFromEnv()`) in every environment, and the
 * failure is still fail-closed and explained at the call site: `assertReady()` refuses the rename
 * before the write, rather than composing without a purge and discovering it too late.
 */
export function createUnconfiguredSlugCache(reason: string): EdgeSlugCache {
  const refuse = (): never => {
    throw new ServiceUnavailableError(`Edge slug cache invalidation is not configured: ${reason}`);
  };
  return {
    assertReady: refuse,
    async purge() {
      return refuse();
    },
  };
}

function withTimeout(
  request: (input: string, init: RequestInit) => Promise<Response>,
  input: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return request(input, { ...init, signal: controller.signal }).finally(() => clearTimeout(timer));
}

/** The signed identity's role is the body digest, so the two cannot drift. */
export function slugCachePurgeDigest(body: string): string {
  return createHash("sha256").update(body).digest("hex");
}

export function createHttpSlugCachePurge(options: {
  endpoint: string;
  secret: string;
  timeoutMs?: number;
  /** Injected in tests; production uses the global fetch. */
  request?: (input: string, init: RequestInit) => Promise<Response>;
}): EdgeSlugCache {
  const { endpoint, secret, timeoutMs = DEFAULT_TIMEOUT_MS, request = fetch } = options;
  // A purge port that cannot sign would answer "not configured" on every call, which is exactly the
  // silent staleness this exists to prevent. Refuse to build it instead.
  if (!secret) {
    throw new ServiceUnavailableError(
      "WORKER_SERVER_SECRET is required to invalidate the edge slug cache",
    );
  }

  return {
    assertReady() {
      // The secret was validated at construction; there is nothing left to discover at call time.
    },

    async purge(slugs) {
      const unique = [
        ...new Set(slugs.map((slug) => slug.trim()).filter((slug) => slug.length > 0)),
      ];
      if (unique.length === 0) return [];

      const body = JSON.stringify({ slugs: unique });
      const identity = await signHmacIdentity(
        { ...slugCachePurgeServiceIdentity, role: slugCachePurgeDigest(body) },
        secret,
      );
      let response: Response;
      try {
        response = await withTimeout(
          request,
          endpoint,
          {
            method: slugCachePurgeRoute.method,
            headers: { ...identity, "content-type": "application/json" },
            body,
          },
          timeoutMs,
        );
      } catch (cause) {
        throw new ServiceUnavailableError("Edge slug cache is unreachable", {
          endpoint,
          slugs: unique,
          reason: cause instanceof Error ? cause.message : String(cause),
        });
      }

      if (!response.ok) {
        throw new ServiceUnavailableError(
          `Edge slug cache invalidation failed (${response.status})`,
          { endpoint, status: response.status, slugs: unique },
        );
      }

      const parsed = slugCachePurgeSchema.safeParse(await response.json().catch(() => null));
      if (!parsed.success) {
        // "It answered 200" is not evidence that it deleted anything; the keys it reports are.
        throw new ServiceUnavailableError("Edge slug cache returned an unreadable answer", {
          endpoint,
          slugs: unique,
        });
      }
      // A 200 that purged nothing is a failed invalidation, not a success to audit as "purged": the
      // rename would be recorded as safe while the old host kept resolving.
      if (parsed.data.purged.length !== unique.length) {
        throw new ServiceUnavailableError("Edge slug cache did not confirm every slug", {
          endpoint,
          requested: unique,
          reported: parsed.data.purged,
        });
      }
      return parsed.data.purged;
    },
  };
}

/** The production port: HTTP to the edge when `EDGE_ORIGIN` and the worker secret are present. */
export function createEdgeSlugCacheFromEnv(env: NodeJS.ProcessEnv = process.env): EdgeSlugCache {
  const endpoint = slugCachePurgeEndpointFromEnv(env);
  if (!endpoint) return createUnconfiguredSlugCache("EDGE_ORIGIN is not set");
  const secret = env.WORKER_SERVER_SECRET?.trim() ?? "";
  if (!secret) return createUnconfiguredSlugCache("WORKER_SERVER_SECRET is not set");
  return createHttpSlugCachePurge({ endpoint, secret });
}
