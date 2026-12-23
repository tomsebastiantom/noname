import {
  matchRedirect,
  type RedirectMap,
  type RedirectRule,
  type RedirectStatus,
  servedRedirectMapSchema,
} from "@noname/documents";
import { fetchWithTimeout } from "@noname/http";
import { readCachedData, readEnvelopeData } from "../boundary";
import { getCached, redirectsCacheKey, setCache } from "../cache";
import { hmacHeaders } from "../hmac";
import { logInfrastructure, logLine, type RequestContext } from "../request-context";
import type { Env } from "../types";
import { classifyUpstreamFailure } from "../upstream";

/**
 * The edge's redirect answer (F4 D7 / §12.3).
 *
 * The map is a **published documents row**; this module is a reader with the platform's one cache, not a store. It
 * reuses the exact shape the other two origin reads use — `getCached` over KV + isolate memory, the shared boundary
 * reader, the shared HMAC signer — because a second cache is a second staleness story, and a wrong redirect is an
 * outage.
 *
 * The TTL is deliberately short (60 s): publishing a corrected map must take effect while the operator is still
 * watching, and a stale redirect is worse than a slow one.
 *
 * Failure policy: a broken lookup is **not** a redirect and not an error page — the request keeps today's behaviour
 * (the storefront/Schema path) and the failure is logged. An outage here must not turn every page on a site into a
 * 5xx.
 */
const REDIRECT_CACHE_TTL = 60;

/** A redirect answer is on every storefront request's path; it may not hold the page for the schema read's 4 s. */
const REDIRECT_LOOKUP_TIMEOUT_MS = 2_000;

/** What the edge answers: the stored target and status. */
export interface RedirectAnswer {
  to: string;
  status: RedirectStatus | 302;
}

const EMPTY_MAP: RedirectMap = { rules: [] };

/** A lookup warning carries the request id when there is a request; a unit test has no context and needs none. */
function warnLookup(context: RequestContext | undefined, message: string, error: string): void {
  if (!context) return;
  logLine(context, { level: "warn", message, error });
}

/** The cached rules for a site, or `null` when the origin could not answer (no caching, caller falls through). */
async function cachedRules(
  env: Env,
  siteId: string,
  context?: RequestContext,
): Promise<RedirectRule[] | null> {
  const key = redirectsCacheKey(siteId);
  const cached = readCachedData(servedRedirectMapSchema, await getCached<unknown>(env, key));
  if (cached) return cached.rules;

  try {
    const res = await fetchWithTimeout(
      `${env.API_ORIGIN}/api/edge/redirects/${encodeURIComponent(siteId)}`,
      { headers: await hmacHeaders("", "", "", env) },
      REDIRECT_LOOKUP_TIMEOUT_MS,
    );
    if (res.status === 404) {
      // An unknown site is a lookup the storefront answers 404 for anyway; caching "no rules" keeps one read per
      // site per TTL instead of one per request.
      void setCache(env, key, EMPTY_MAP, REDIRECT_CACHE_TTL);
      return EMPTY_MAP.rules;
    }
    if (!res.ok) {
      // Not cached: a 5xx during a restart must not suppress this site's redirects for the whole TTL.
      warnLookup(context, "redirect map upstream failure", String(res.status));
      return null;
    }

    const read = readEnvelopeData(servedRedirectMapSchema, await res.json());
    if (read.kind === "missing") {
      void setCache(env, key, EMPTY_MAP, REDIRECT_CACHE_TTL);
      return EMPTY_MAP.rules;
    }
    if (read.kind === "invalid") {
      // A drifted payload is not cached: the next deploy's code must be able to read it, and treating it as "no
      // redirects" for a full TTL would hide a broken origin behind a working storefront.
      warnLookup(context, "redirect map contract violation", read.detail);
      return null;
    }
    void setCache(env, key, read.data, REDIRECT_CACHE_TTL);
    return read.data.rules;
  } catch (error) {
    logInfrastructure("redirects", "warn", `${siteId} redirect map unreachable`, error);
    warnLookup(context, "redirect map lookup failed", classifyUpstreamFailure(error).detail);
    return null;
  }
}

/**
 * The redirect this request path matches, or `null` when it should be served normally.
 *
 * Called before the storefront/schema fallback, so a published rule wins over the page at the same path — that is
 * the point of a migration map: the old path must not resolve to anything else.
 */
export async function findRedirect(
  env: Env,
  siteId: string,
  pathname: string,
  context?: RequestContext,
): Promise<RedirectAnswer | null> {
  const rules = await cachedRules(env, siteId, context);
  if (!rules || rules.length === 0) return null;
  return matchRedirect(rules, pathname);
}

/** The answer: the configured status, the same-origin `Location`, and no browser-side permanence. */
export function redirectResponse(match: RedirectAnswer): Response {
  return new Response(null, {
    status: match.status,
    headers: {
      Location: match.to,
      // Observability (F4 §12.3): an edge redirect is distinguishable from an origin 3xx in one header, in both the
      // response log and the browser network tab.
      "x-noname-redirect": "hit",
      // 301/308 are permanent *for the route*, but the map is editable data: a wrong rule is an outage, so the
      // browser must re-ask rather than pin it past the next publish. The edge's own KV cache is what absorbs cost.
      "Cache-Control": "no-store",
    },
  });
}
