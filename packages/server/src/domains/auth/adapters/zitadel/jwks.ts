/**
 * ZITADEL JWKS resolution for origin-side access-token verification.
 *
 * The edge worker validates JWTs with `@cfworker/jwt`. The origin previously
 * trusted the raw token without verifying it, which is only safe while every
 * request is guaranteed to have passed through the edge. Since public routes
 * and stream-ticket paths can forward a caller-supplied credential (header or
 * `?access_token=`), the origin must verify the signature itself before
 * deriving identity or permissions.
 *
 * Keys are cached per issuer. An unknown `kid` triggers a single refetch so
 * ZITADEL key rotation does not require a restart.
 */

import type { AccessTokenHeader } from "@noname/auth";
import { fetchWithTimeout, HTTP_BUDGETS } from "@noname/http";
import { noteSwallowed } from "../../../../platform/swallowed";
import { zitadelIssuer } from "../../../../platform/zitadel-issuer";

/** `kid` is part of JWKS but absent from the DOM `JsonWebKey` type. */
export type SigningJwk = JsonWebKey & { kid?: string };

interface DiscoveryDocument {
  jwks_uri?: unknown;
}

interface JwksDocument {
  keys?: unknown;
}

interface CachedJwks {
  keys: SigningJwk[];
  expiresAt: number;
}

const DISCOVERY_TTL_MS = 60 * 60 * 1000;
/**
 * Floor between forced refreshes. An unknown `kid` used to refetch on every request, so a caller sending
 * arbitrary kids could make the origin hammer ZITADEL. Rotation still lands within this window.
 */
const MIN_FORCE_REFRESH_MS = 30_000;
const JWKS_TTL_MS = 5 * 60 * 1000;

/** The key cache and the state of refreshing it — one mutable thing, process-wide because the keys are. */
const cacheState: {
  discovery: { issuer: string; jwksUri: string; expiresAt: number } | null;
  jwks: CachedJwks | null;
  inflight: Promise<CachedJwks | null> | null;
  lastForcedRefreshAt: number;
} = { discovery: null, jwks: null, inflight: null, lastForcedRefreshAt: 0 };

function isSigningJwk(value: unknown): value is SigningJwk {
  return (
    Boolean(value) && typeof value === "object" && typeof (value as SigningJwk).kty === "string"
  );
}

async function discoverJwksUri(issuer: string): Promise<string | null> {
  const now = Date.now();
  if (
    cacheState.discovery &&
    cacheState.discovery.issuer === issuer &&
    cacheState.discovery.expiresAt > now
  ) {
    return cacheState.discovery.jwksUri;
  }
  try {
    const url = `${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`;
    const response = await fetchWithTimeout(url, {}, HTTP_BUDGETS.jwks);
    if (!response.ok) return null;
    const document = (await response.json()) as DiscoveryDocument;
    if (typeof document.jwks_uri !== "string" || !document.jwks_uri) return null;
    cacheState.discovery = {
      issuer,
      jwksUri: document.jwks_uri,
      expiresAt: now + DISCOVERY_TTL_MS,
    };
    return document.jwks_uri;
  } catch (cause) {
    noteSwallowed("auth.jwks-discovery", cause);
    return null;
  }
}

async function fetchJwks(jwksUri: string): Promise<CachedJwks | null> {
  try {
    const response = await fetchWithTimeout(jwksUri, {}, HTTP_BUDGETS.jwks);
    if (!response.ok) return null;
    const document = (await response.json()) as JwksDocument;
    if (!Array.isArray(document.keys)) return null;
    const keys = document.keys.filter(isSigningJwk);
    if (keys.length === 0) return null;
    return { keys, expiresAt: Date.now() + JWKS_TTL_MS };
  } catch (cause) {
    noteSwallowed("auth.jwks-discovery", cause);
    return null;
  }
}

/**
 * Load the key set, deduplicating concurrent refreshes. A cached-but-expired
 * set is still served if the refresh fails, so a brief ZITADEL outage does not
 * sign every user out.
 */
async function loadJwks(issuer: string, force: boolean): Promise<CachedJwks | null> {
  const now = Date.now();
  if (!force && cacheState.jwks && cacheState.jwks.expiresAt > now) return cacheState.jwks;
  if (cacheState.inflight) return cacheState.inflight;

  const previous = cacheState.jwks;
  cacheState.inflight = (async () => {
    const jwksUri = await discoverJwksUri(issuer);
    if (!jwksUri) return previous;
    const fetched = await fetchJwks(jwksUri);
    if (fetched) {
      cacheState.jwks = fetched;
      return fetched;
    }
    return previous;
  })();

  try {
    return await cacheState.inflight;
  } finally {
    cacheState.inflight = null;
  }
}

function selectKey(keys: SigningJwk[], header: AccessTokenHeader): SigningJwk | null {
  if (header.kid) {
    return keys.find((key) => key.kid === header.kid) ?? null;
  }
  // No kid: only safe to guess when the issuer publishes exactly one key.
  return keys.length === 1 ? (keys[0] as SigningJwk) : null;
}

/** Resolve the signing key for a token header, refreshing once on an unknown kid. */
export async function resolveZitadelJwk(header: AccessTokenHeader): Promise<JsonWebKey | null> {
  const issuer = zitadelIssuer();

  const cached = await loadJwks(issuer, false);
  const fromCache = cached ? selectKey(cached.keys, header) : null;
  if (fromCache) return fromCache;

  // Unknown kid (or no keys yet): refetch at most once per floor, so a stream of unknown kids cannot turn
  // every request into an upstream call.
  const now = Date.now();
  if (cacheState.jwks && now - cacheState.lastForcedRefreshAt < MIN_FORCE_REFRESH_MS) return null;
  cacheState.lastForcedRefreshAt = now;

  const refreshed = await loadJwks(issuer, true);
  return refreshed ? selectKey(refreshed.keys, header) : null;
}

/** Test seam — clears cached discovery/JWKS documents and in-flight state. */
export function resetZitadelJwksCache(): void {
  cacheState.discovery = null;
  cacheState.jwks = null;
  cacheState.inflight = null;
  cacheState.lastForcedRefreshAt = 0;
}
