import { fetchWithTimeout } from "@noname/auth";
import { storeSlugFromHost } from "@noname/shared";
import { getCached, isMiss, setCache, setMissCache, slugCacheKey } from "./cache";
import { hmacHeaders } from "./hmac";
import { logInfrastructure } from "./request-context";
import type { Env } from "./types";
import { classifyUpstreamFailure, type UpstreamFailure } from "./upstream";

const SLUG_CACHE_TTL = 300;

/**
 * What happened when resolving a store slug.
 *
 * `missing` and `unavailable` used to be the same `null`, so an origin outage looked like an unknown tenant: the
 * storefront served a 200 shell (WRK-07).
 */
export type SiteResolution =
  | { kind: "found"; orgId: string }
  | { kind: "missing" }
  | { kind: "unavailable"; failure: UpstreamFailure };

/** Resolve store slug to org id — KV cache, then API. Negative-caches only a definitive miss. */
export async function resolveSite(env: Env, siteId: string): Promise<SiteResolution> {
  const slug = siteId.trim().toLowerCase();
  if (!slug) return { kind: "missing" };

  const cached = await getCached<{ orgId: string }>(env, slugCacheKey(slug));
  if (cached?.orgId) return { kind: "found", orgId: cached.orgId };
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

  const body = (await res.json()) as { data?: { orgId?: string } };
  const orgId = body.data?.orgId ?? null;
  if (!orgId) return { kind: "missing" };
  await setCache(env, slugCacheKey(slug), { orgId }, SLUG_CACHE_TTL);
  return { kind: "found", orgId };
}

export async function resolveSiteFromHost(env: Env, host: string): Promise<SiteResolution> {
  const slug = storeSlugFromHost(host);
  if (!slug) return { kind: "missing" };
  return resolveSite(env, slug);
}
