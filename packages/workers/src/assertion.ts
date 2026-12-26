import {
  EDGE_ASSERTION_VERSION,
  type EdgeAssertionClaims,
  edgeAssertionJwk,
  importEdgePrivateKey,
  importEdgePublicKey,
  signEdgeAssertion,
} from "@noname/auth";
import type { Env } from "./types";

/**
 * Mints the per-request identity assertion (stage 2 of docs/2026-11-21/RFC-EDGE-IDENTITY-ASSERTION.md).
 *
 * Asymmetric on purpose: this worker holds the only private key, and every consumer verifies with a public key,
 * so a compromised origin cannot forge identities. See the RFC for why the shared HMAC secret was the wrong end
 * state even though it authenticates correctly.
 *
 * Optional by configuration: without the five env values the edge falls back to the HMAC identity headers, which
 * is what local dev and the current tests use. A deployment that *has* configured them always mints.
 */

const ASSERTION_LIFETIME_SECONDS = 60;

type CachedKey = { cacheKey: string; key: CryptoKey };
let cachedPrivate: CachedKey | null = null;
let cachedPublic: { cacheKey: string; jwk: Record<string, unknown> } | null = null;

function config(env: Env) {
  const values = {
    privateKey: env.EDGE_ASSERTION_PRIVATE_KEY?.trim(),
    publicKey: env.EDGE_ASSERTION_PUBLIC_KEY?.trim(),
    keyId: env.EDGE_ASSERTION_KID?.trim(),
    issuer: env.EDGE_ASSERTION_ISSUER?.trim(),
    audience: env.EDGE_ASSERTION_AUDIENCE?.trim(),
  };
  const configured = Object.values(values).filter((value) => Boolean(value)).length;
  // All five or none (WRK-04). A partially configured deployment used to look unconfigured, so the edge silently
  // kept minting HMAC identities and the stronger lane was never on — a downgrade nobody would notice.
  if (configured === 0) return null;
  if (configured < 5) {
    const missing = Object.entries(values)
      .filter(([, value]) => !value)
      .map(([name]) => name);
    throw new Error(
      `edge assertion is partially configured (missing: ${missing.join(", ")}); set all five values or none`,
    );
  }
  return values as {
    privateKey: string;
    publicKey: string;
    keyId: string;
    issuer: string;
    audience: string;
  };
}

export function edgeAssertionConfigured(env: Env): boolean {
  return config(env) !== null;
}

async function privateKeyFor(pkcs8: string): Promise<CryptoKey> {
  if (cachedPrivate?.cacheKey === pkcs8) return cachedPrivate.key;
  const key = await importEdgePrivateKey(pkcs8);
  cachedPrivate = { cacheKey: pkcs8, key };
  return key;
}

/**
 * Returns the assertion token, or `null` when this deployment has not configured stage 2.
 *
 * `roles` must come from the verified token payload only — never from a request header or body.
 */
export async function mintEdgeAssertion(
  env: Env,
  input: {
    orgId: string;
    userId: string;
    roles: readonly string[];
    sessionId?: string | null;
  },
): Promise<string | null> {
  const cfg = config(env);
  if (!cfg) return null;

  const key = await privateKeyFor(cfg.privateKey);
  const now = Math.floor(Date.now() / 1000);

  const claims: EdgeAssertionClaims = {
    v: EDGE_ASSERTION_VERSION,
    iss: cfg.issuer,
    aud: cfg.audience,
    org: input.orgId || null,
    sub: input.userId || null,
    roles: [...input.roles],
    sid: input.sessionId ?? null,
    iat: now,
    exp: now + ASSERTION_LIFETIME_SECONDS,
    jti: crypto.randomUUID(),
  };

  return signEdgeAssertion(claims, key, cfg.keyId);
}

/**
 * The public key set, so a third party can verify without holding anything secret.
 * Served at `/.well-known/jwks.json`; cached in module scope because the JWK is static per deployment.
 */
export async function edgeJwks(env: Env): Promise<{ keys: Array<Record<string, unknown>> } | null> {
  const cfg = config(env);
  if (!cfg) return null;
  if (cachedPublic?.cacheKey === cfg.publicKey) return { keys: [cachedPublic.jwk] };

  const publicKey = await importEdgePublicKey(cfg.publicKey);
  const jwk = await edgeAssertionJwk(publicKey, cfg.keyId);
  cachedPublic = { cacheKey: cfg.publicKey, jwk };
  return { keys: [jwk] };
}

/** Test seam: the module caches imported keys, which would otherwise leak between cases. */
export function resetEdgeAssertionCache(): void {
  cachedPrivate = null;
  cachedPublic = null;
}
