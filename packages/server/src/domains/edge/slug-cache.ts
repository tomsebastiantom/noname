import { signHmacIdentity } from "@noname/auth";
import { slugCachePurgeRoute, slugCachePurgeSchema } from "@noname/contracts";
import { ServiceUnavailableError } from "../../kernel/errors/domain-error";

/**
 * The API's port for invalidating the edge's `slug:<slug>` cache.
 *
 * The edge resolves a host to an org through KV (`packages/workers/src/resolve-slug.ts`), with a
 * 5-minute TTL and a negative entry for a definitive miss. A rename leaves two wrong answers behind:
 * `slug:<old>` still resolves the old host to this org, and `slug:<new>` may hold a miss cached before
 * the tenant claimed it. Both have to go, and only the process that owns the binding can delete them.
 *
 * So the caller names **slugs**; the edge derives the keys with the same `slugCacheKey` its resolver
 * writes them with. The request is authenticated with the shared worker secret as the API's system
 * identity — the edge refuses any identity with an org/user/role, so a captured user signature cannot
 * be replayed into a cache purge.
 *
 * Precedent: this is Cloudflare's cache-purge shape (the service that owns the cache exposes a purge
 * API and callers name URLs/tags, not storage keys), Next.js `revalidateTag`, and Varnish `BAN`.
 */
export interface EdgeSlugCache {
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
 * failure is still fail-closed and explained at the call site: a rename answers 503 saying what is
 * missing, rather than being composed without a purge and silently leaving the old host resolving.
 */
export function createUnconfiguredSlugCache(reason: string): EdgeSlugCache {
  return {
    async purge() {
      throw new ServiceUnavailableError(
        `Edge slug cache invalidation is not configured: ${reason}`,
      );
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
    async purge(slugs) {
      const unique = [
        ...new Set(slugs.map((slug) => slug.trim()).filter((slug) => slug.length > 0)),
      ];
      if (unique.length === 0) return [];

      const identity = await signHmacIdentity({ orgId: "", userId: "", role: "" }, secret);
      let response: Response;
      try {
        response = await withTimeout(
          request,
          endpoint,
          {
            method: slugCachePurgeRoute.method,
            headers: { ...identity, "content-type": "application/json" },
            body: JSON.stringify({ slugs: unique }),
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
      return parsed.data.purged;
    },
  };
}
