import {
  EDGE_ASSERTION_HEADER,
  type EdgeAssertionClaims,
  importEdgePublicKeyJwk,
  verifyEdgeAssertion,
} from "@noname/auth";
import { isValidKeyId } from "@noname/signing";
import { logRaw } from "./logger";
import {
  countSwallowed,
  noteSwallowed,
  noteSwallowedUnreachable,
  unreachableCode,
} from "./swallowed";

/**
 * Origin side of the edge identity assertion (docs/2026-11-21/RFC-EDGE-IDENTITY-ASSERTION.md, stage 2).
 *
 * **Keys come from the edge's public JWKS, not from configuration.** A second source of truth is a security
 * problem, not a convenience: a stale `kid` in env keeps accepting a key that was meant to be revoked, and drift
 * between the two is silent until traffic fails. So there is exactly one authority — `/.well-known/jwks.json` —
 * and the origin caches it.
 *
 * Three properties make "one source" safe rather than merely simple:
 *
 * 1. **A staleness bound.** A cache entry older than `maxStaleMs` is not trusted, even if the network is down.
 *    Without this, "edge unreachable" silently means "old keys valid forever", which reverses revocation.
 * 2. **Refetch on an unknown `kid`, rate limited.** Rotation publishes a new key; the first request carrying it
 *    triggers one refetch. The rate limit stops a stream of random `kid`s from turning cache misses into a flood.
 * 3. **Single flight.** Concurrent misses share one fetch rather than stampeding the edge.
 */

export const ASSERTED_IDENTITY_KEY = "assertedIdentity" as const;

export type EdgeAssertionConfig = {
  jwksUrl: string;
  issuer: string;
  audience: string;
  /** How long a fetched key set is considered fresh. */
  ttlMs: number;
  /** How old a key set may be before verification fails, even if the last refresh failed. */
  maxStaleMs: number;
  /** Floor between two fetches, so a `kid`-miss storm cannot amplify into request volume. */
  minFetchIntervalMs: number;
};

const DEFAULT_TTL_MS = 5 * 60_000;
const DEFAULT_MAX_STALE_MS = 60 * 60_000;
const DEFAULT_MIN_FETCH_INTERVAL_MS = 5_000;
const FETCH_TIMEOUT_MS = 5_000;
const MAX_JWKS_BYTES = 100_000;

type CachedKeySet = {
  keys: ReadonlyMap<string, CryptoKey>;
  fetchedAt: number;
};

/** The edge key set and the state of fetching it — one mutable thing, process-wide because the keys are. */
const keySetState: {
  cached: CachedKeySet | null;
  inflight: Promise<CachedKeySet | null> | null;
  lastFetchAttemptAt: number;
  /**
   * The dependency state we last *reported*, not the last attempt's outcome.
   *
   * A retry loop and a boot that precedes the edge produce the same refusal repeatedly; logging each one is noise
   * that trains a reader to ignore the line that matters. One line when reachability changes, and one when it
   * comes back, is the whole story — the metric still counts every attempt.
   */
  reportedUnreachable: string | null;
} = { cached: null, inflight: null, lastFetchAttemptAt: 0, reportedUnreachable: null };

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * Configuration is a URL, not a key set. The URL is operator-supplied and must be HTTPS except for a loopback
 * development origin — a plaintext JWKS would let anyone on the path substitute keys.
 */
export function edgeAssertionConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): EdgeAssertionConfig | null {
  const jwksUrl = env.EDGE_ASSERTION_JWKS_URL?.trim();
  const issuer = env.EDGE_ASSERTION_ISSUER?.trim();
  const audience = env.EDGE_ASSERTION_AUDIENCE?.trim();
  if (!jwksUrl || !issuer || !audience) return null;

  let url: URL;
  try {
    url = new URL(jwksUrl);
  } catch (cause) {
    noteSwallowed("platform.edge-assertion-parse", cause);
    return null;
  }
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) return null;

  return {
    jwksUrl: url.toString(),
    issuer,
    audience,
    ttlMs: positiveInt(env.EDGE_ASSERTION_JWKS_TTL_MS, DEFAULT_TTL_MS),
    maxStaleMs: positiveInt(env.EDGE_ASSERTION_JWKS_MAX_STALE_MS, DEFAULT_MAX_STALE_MS),
    minFetchIntervalMs: positiveInt(
      env.EDGE_ASSERTION_JWKS_MIN_FETCH_INTERVAL_MS,
      DEFAULT_MIN_FETCH_INTERVAL_MS,
    ),
  };
}

/**
 * A verifier must reject a malformed `kid` before it becomes a cache key or a refetch trigger (SIG-03). Any string
 * used to be accepted, so the JWKS map and the rate limiter both took arbitrary request text.
 */
function keyIdFromToken(token: string): string | null {
  const [headerPart] = token.split(".");
  if (!headerPart) return null;
  try {
    const padded = headerPart.replace(/-/g, "+").replace(/_/g, "/");
    const json = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
    const header = JSON.parse(json) as { kid?: unknown };
    if (typeof header.kid !== "string") return null;
    return isValidKeyId(header.kid) ? header.kid : null;
  } catch (cause) {
    noteSwallowed("platform.edge-assertion-key", cause);
    return null;
  }
}

/** Fetches and parses a JWKS document. Returns `null` on any failure — callers decide what staleness allows. */
async function fetchKeySet(config: EdgeAssertionConfig): Promise<CachedKeySet | null> {
  try {
    const response = await fetch(config.jwksUrl, {
      // A redirect could move us to a host we did not pin; refuse rather than follow.
      redirect: "error",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { accept: "application/json" },
    });
    if (!response.ok) return null;

    const body = await response.text();
    if (body.length > MAX_JWKS_BYTES) return null;

    const parsed = JSON.parse(body) as { keys?: unknown };
    if (!Array.isArray(parsed.keys)) return null;

    const keys = new Map<string, CryptoKey>();
    for (const entry of parsed.keys) {
      if (!entry || typeof entry !== "object") continue;
      const jwk = entry as JsonWebKey & { kid?: unknown };
      if (typeof jwk.kid !== "string" || !jwk.kid) continue;
      // Only Ed25519 is accepted; a weaker or unexpected algorithm in the set is ignored, not trusted.
      if (jwk.kty !== "OKP" || jwk.crv !== "Ed25519") continue;
      try {
        keys.set(jwk.kid, await importEdgePublicKeyJwk(jwk));
      } catch (cause) {
        // A malformed entry must not take the whole set down.
        noteSwallowed("platform.edge-assertion-set-entry", cause);
      }
    }

    // An empty or fully-unsupported set is **authoritative**, not a failure: it means "no key is currently
    // valid". Returning null here would keep the previous set alive past a revocation, which is the exact hole
    // this design closes. A malformed body is still a failure (handled above).
    return { keys, fetchedAt: Date.now() };
  } catch (cause) {
    const code = unreachableCode(cause);
    if (code === null) {
      // Not a connectivity state: a bad URL, TLS, a malformed body. The trace *is* the diagnosis.
      noteSwallowed("platform.edge-assertion-key", cause);
    } else if (keySetState.reportedUnreachable !== code) {
      // First report of this outage. Every later attempt is counted, not printed.
      keySetState.reportedUnreachable = code;
      noteSwallowedUnreachable("platform.edge-assertion-key", cause);
    } else {
      countSwallowed("platform.edge-assertion-key");
    }
    return null;
  }
}

/**
 * Returns a key set to work with, refreshing when freshness or `force` requires it.
 *
 * On failure the previous set is returned unchanged: the caller decides whether it is still within the staleness
 * bound. That separation is what lets "network down" degrade to "bounded old keys" instead of "reject everything
 * instantly" or "trust forever".
 */
async function loadKeySet(
  config: EdgeAssertionConfig,
  options: { force?: boolean } = {},
): Promise<CachedKeySet | null> {
  const now = Date.now();
  const fresh = keySetState.cached !== null && now - keySetState.cached.fetchedAt <= config.ttlMs;
  if (fresh && !options.force) return keySetState.cached;
  if (keySetState.inflight) return keySetState.inflight;

  // Rate limit both TTL refreshes and `kid`-miss refetches.
  if (now - keySetState.lastFetchAttemptAt < config.minFetchIntervalMs) return keySetState.cached;

  keySetState.lastFetchAttemptAt = now;
  keySetState.inflight = fetchKeySet(config)
    .then((set) => {
      if (set) {
        keySetState.cached = set;
        if (keySetState.reportedUnreachable !== null) {
          // Close the outage with a line: "recovered" is information a person needs after being told it was down.
          keySetState.reportedUnreachable = null;
          logRaw("info", "[edge-assertion] edge JWKS reachable — assertion keys loaded");
        }
      }
      return keySetState.cached;
    })
    .catch(() => keySetState.cached)
    .finally(() => {
      keySetState.inflight = null;
    });

  return keySetState.inflight;
}

export type AssertionCheck =
  | { ok: true; claims: EdgeAssertionClaims }
  | { ok: false; reason: string };

export async function verifyAssertionHeader(
  token: string,
  config: EdgeAssertionConfig,
  options: { now?: number } = {},
): Promise<AssertionCheck> {
  const kid = keyIdFromToken(token);
  if (!kid) return { ok: false, reason: "bad_header" };

  let set = await loadKeySet(config);
  if (!set) return { ok: false, reason: "keys_unavailable" };

  // Staleness is checked before use: an unbounded old set is the failure mode this design exists to avoid.
  if (Date.now() - set.fetchedAt > config.maxStaleMs) {
    const refreshed = await loadKeySet(config, { force: true });
    if (refreshed) set = refreshed;
    if (Date.now() - set.fetchedAt > config.maxStaleMs) {
      return { ok: false, reason: "keys_stale" };
    }
  }

  let key = set.keys.get(kid);
  if (!key) {
    // Rotation: an unknown `kid` is the signal to refresh once, not to reject immediately.
    const refreshed = await loadKeySet(config, { force: true });
    if (refreshed) set = refreshed;
    key = set.keys.get(kid);
  }
  if (!key) return { ok: false, reason: "unknown_key_id" };

  const result = await verifyEdgeAssertion(token, key, {
    issuer: config.issuer,
    audience: config.audience,
    keyId: kid,
    ...(options.now !== undefined ? { now: options.now } : {}),
  });

  return result.ok ? { ok: true, claims: result.claims } : { ok: false, reason: result.reason };
}

/**
 * Warm the cache at boot so the first authenticated request does not pay for a fetch, and so a deployment fails
 * visibly (in logs) rather than per-request. Verification still fails closed if this never succeeds.
 */
export async function warmEdgeAssertionKeys(
  config: EdgeAssertionConfig | null = edgeAssertionConfigFromEnv(),
): Promise<boolean> {
  if (!config) return false;
  keySetState.lastFetchAttemptAt = 0;
  const set = await loadKeySet(config, { force: true });
  return set !== null;
}

/** Test seam: the key cache is module state. */
export function resetAssertionKeyCache(): void {
  keySetState.cached = null;
  keySetState.inflight = null;
  keySetState.lastFetchAttemptAt = 0;
  keySetState.reportedUnreachable = null;
}

export { EDGE_ASSERTION_HEADER };
