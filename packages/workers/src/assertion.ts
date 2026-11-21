import {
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
  const privateKey = env.EDGE_ASSERTION_PRIVATE_KEY?.trim();
  const publicKey = env.EDGE_ASSERTION_PUBLIC_KEY?.trim();
  const keyId = env.EDGE_ASSERTION_KID?.trim();
  const issuer = env.EDGE_ASSERTION_ISSUER?.trim();
  const audience = env.EDGE_ASSERTION_AUDIENCE?.trim();
  if (!privateKey || !publicKey || !keyId || !issuer || !audience) return null;
  return { privateKey, publicKey, keyId, issuer, audience };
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
    v: 1,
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
