import { tenantSlugResolutionSchema } from "@noname/contracts";
import { fetchWithTimeout } from "@noname/http";
import { storeSlugFromHost } from "@noname/shared";
import { readCachedData, readEnvelopeData } from "./boundary";
import { getCached, isMiss, setCache, setMissCache, slugCacheKey } from "./cache";
import { hmacHeaders } from "./hmac";
import { logInfrastructure } from "./request-context";
import type { Env } from "./types";
import { classifyUpstreamFailure, contractViolation, type UpstreamFailure } from "./upstream";

const SLUG_CACHE_TTL = 300;

/**
 * What happened when resolving a store slug.
 *
 * `missing` and `unavailable` used to be the same `null`, so an origin outage looked like an unknown tenant: the
 * storefront served a 200 shell (WRK-07).
 */
export type SiteResolution =
  | { kind: "found"; orgId: string; servable: boolean }
  | { kind: "missing" }
  | { kind: "unavailable"; failure: UpstreamFailure };

/**
 * Resolve store slug to org id and public readiness — KV cache, then API.
 *
 * Only definitive **positive** answers are cached: a miss is negative-cached for the short default
 * window, and a `servable: false` answer is never cached. That asymmetry is what keeps readiness
 * flips visible: a tenant that just became ready is served on the next request instead of waiting
 * out a stale "not ready" entry. A cached entry from an older deploy (no `servable`) fails schema
 * validation and is treated as a miss, so it is re-resolved rather than assumed servable.
 */
export async function resolveSite(env: Env, siteId: string): Promise<SiteResolution> {
  const slug = siteId.trim().toLowerCase();
  if (!slug) return { kind: "missing" };

  const cached = await getCached<unknown>(env, slugCacheKey(slug));
  // A cache entry from an older deploy is validated like any other input: an entry this version cannot read is a miss.
  const resolved = readCachedData(tenantSlugResolutionSchema, cached);
  if (resolved?.servable) return { kind: "found", orgId: resolved.orgId, servable: true };
  if (isMiss(cached)) return { kind: "missing" };

  let res: Response;
  try {
    res = await fetchWithTimeout(
      `${env.API_ORIGIN}/api/tenants/resolve/${encodeURIComponent(slug)}`,
      { headers: await hmacHeaders("", "", "", env) },
    );
  } catch (error) {
    // An origin outage must never throw out of the worker — an unguarded await here previously killed the
    // wrangler dev process outright — and it must not be cached as a miss.
    logInfrastructure(
      "resolve-slug",
      "warn",
      `${slug} upstream unreachable — not caching, will retry`,
      error,
    );
    return { kind: "unavailable", failure: classifyUpstreamFailure(error) };
  }

  if (res.status === 404) {
    // Only a definitive "no such slug" is worth negative-caching.
    await setMissCache(env, slugCacheKey(slug));
    return { kind: "missing" };
  }
  if (!res.ok) {
    // A 5xx previously poisoned the cache for the whole miss window, so a brief API restart became ~60s of 400s
    // for a perfectly valid tenant.
    logInfrastructure(
      "resolve-slug",
      "warn",
      `${slug} upstream ${res.status} — not caching, will retry`,
    );
    return {
      kind: "unavailable",
      failure: {
        code: "origin_unavailable",
        retryAfterSeconds: 15,
        detail: `HTTP ${res.status}`,
      },
    };
  }

  // WRK-06: the slug payload is a contract too — one boundary reader for both origin calls.
  const read = readEnvelopeData(tenantSlugResolutionSchema, await res.json());
  if (read.kind === "missing") return { kind: "missing" };
  if (read.kind === "invalid") {
    logInfrastructure("resolve-slug", "warn", `${slug} contract violation: ${read.detail}`);
    return { kind: "unavailable", failure: contractViolation(read.detail) };
  }
  // Positive readiness is cacheable; non-servable is not (a stale negative would hide the flip).
  if (read.data.servable) await setCache(env, slugCacheKey(slug), read.data, SLUG_CACHE_TTL);
  return { kind: "found", orgId: read.data.orgId, servable: read.data.servable };
}

export async function resolveSiteFromHost(env: Env, host: string): Promise<SiteResolution> {
  const slug = storeSlugFromHost(host);
  if (!slug) return { kind: "missing" };
  return resolveSite(env, slug);
}
