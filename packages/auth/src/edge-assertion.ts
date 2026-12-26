import {
  ED25519,
  exportPublicJwk,
  fromBase64UrlStrict,
  importPrivateKeyPkcs8,
  importPublicKeyJwk,
  importPublicKeySpki,
  signBytes,
  textToBase64Url,
  toBase64Url,
  verifyBytes,
} from "@noname/signing";

/**
 * Edge identity assertion — a compact JWS the edge mints and any service can verify with a public key.
 *
 * Why asymmetric: with a shared HMAC secret every *verifier* is also a forger. Here the edge holds the private
 * key and every consumer holds only the public key, so a compromised origin can consume identities but cannot
 * create them. See docs/2026-11-21/RFC-EDGE-IDENTITY-ASSERTION.md (stage 2).
 *
 * Deliberate properties:
 * - **Stateless verification.** No network call, no database read: import the public key once, verify per
 *   request. That is what makes the check scale.
 * - **Audience and expiry are identity**, not metadata: a token for another service, or one from a minute ago,
 *   is rejected.
 * - **Facts, not permissions.** The assertion says who the caller is (`org`, `sub`, `roles`); the origin alone
 *   maps those to permissions, so a capability change never requires a worker deploy.
 *
 * Crypto lives in `@noname/signing` so this and release attestations share one Ed25519 implementation. The *keys*
 * stay separate — see docs/2026-11-21/KEY-MANAGEMENT.md.
 */

export const EDGE_ASSERTION_HEADER = "x-noname-assertion";
/**
 * Envelope version.
 *
 * v2 (D-005) marks role keys as filtered to the assertion's acting org and without service grants.
 * A v1 assertion could carry unfiltered roles for the acting org, so the v2 origin rejects it
 * (`bad_version`) instead of accepting it via a version-tolerant check. Both sides check the exact
 * version, so a mixed fleet fails closed in either direction (old origin rejects v2, new origin
 * rejects v1): deploy edge and origin together, not as a rolling one-side update.
 */
export const EDGE_ASSERTION_VERSION = 2;
export const EDGE_ASSERTION_ALG: typeof ED25519 = ED25519;

export type EdgeAssertionClaims = {
  /** Envelope version. A verifier rejects what it does not understand rather than guessing. */
  v: typeof EDGE_ASSERTION_VERSION;
  iss: string;
  aud: string;
  /** Absent for an anonymous caller. */
  org: string | null;
  sub: string | null;
  /**
   * Role **keys** from the *verified* token, filtered to the request's acting organization (D-005),
   * never from a request header or body: the caller's platform roles plus the vertical role keys a
   * registered manifest declares (`commerce:operator`, D-001c). Service-role keys are never asserted —
   * the origin resolves service grants server-side (D-004).
   * The origin — not the edge — maps them to permissions, so the assertion states who the caller is and
   * never what they may do. A key no manifest declares grants nothing there, and the edge does not mint
   * one it cannot name.
   */
  roles: string[];
  sid: string | null;
  /** Seconds since epoch. */
  iat: number;
  /** Seconds since epoch; short — this describes one request, not a session. */
  exp: number;
  /** Request correlation id, so an operator can trace a decision to a request. */
  jti: string;
};

export type EdgeAssertionFailure =
  | "malformed"
  | "bad_header"
  | "unsupported_alg"
  | "bad_signature"
  | "bad_version"
  | "expired"
  | "not_yet_valid"
  | "wrong_issuer"
  | "wrong_audience"
  | "wrong_key_id";

export type EdgeAssertionVerification =
  | { ok: true; claims: EdgeAssertionClaims }
  | { ok: false; reason: EdgeAssertionFailure };

/** PKCS#8 DER, base64 — the format Vault and Wrangler secrets carry. */
export async function importEdgePrivateKey(pkcs8Base64: string): Promise<CryptoKey> {
  return importPrivateKeyPkcs8(pkcs8Base64);
}

/** SPKI DER, base64. Public by definition; safe to ship in env or serve over JWKS. */
export async function importEdgePublicKey(spkiBase64: string): Promise<CryptoKey> {
  return importPublicKeySpki(spkiBase64);
}

/** Same key, from a JWKS document entry. The wire format the origin actually consumes. */
export async function importEdgePublicKeyJwk(jwk: JsonWebKey): Promise<CryptoKey> {
  return importPublicKeyJwk(jwk);
}

export async function signEdgeAssertion(
  claims: EdgeAssertionClaims,
  privateKey: CryptoKey,
  keyId: string,
): Promise<string> {
  const header = textToBase64Url(
    JSON.stringify({ alg: EDGE_ASSERTION_ALG, typ: "JWT", kid: keyId }),
  );
  const payload = textToBase64Url(JSON.stringify(claims));
  const signingInput = `${header}.${payload}`;

  const signature = await signBytes(privateKey, new TextEncoder().encode(signingInput));
  return `${signingInput}.${toBase64Url(signature)}`;
}

/**
 * Verifies signature, envelope version, issuer, audience and lifetime — in that order, failing closed.
 *
 * `skewSeconds` tolerates clock difference between edge and origin; 30s matches what IAP documents.
 */
export async function verifyEdgeAssertion(
  token: string,
  publicKey: CryptoKey,
  options: {
    issuer: string;
    audience: string;
    keyId?: string;
    now?: number;
    skewSeconds?: number;
  },
): Promise<EdgeAssertionVerification> {
  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false, reason: "malformed" };
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];

  let header: { alg?: unknown; typ?: unknown; kid?: unknown };
  let claims: EdgeAssertionClaims;
  try {
    header = JSON.parse(new TextDecoder().decode(fromBase64UrlStrict(headerPart)));
    claims = JSON.parse(new TextDecoder().decode(fromBase64UrlStrict(payloadPart)));
  } catch {
    return { ok: false, reason: "bad_header" };
  }

  if (header.alg !== EDGE_ASSERTION_ALG) return { ok: false, reason: "unsupported_alg" };
  if (options.keyId && header.kid !== options.keyId) return { ok: false, reason: "wrong_key_id" };

  // Signature first: nothing in the payload may be trusted before this passes.
  const valid = await verifyBytes(
    publicKey,
    new TextEncoder().encode(`${headerPart}.${payloadPart}`),
    fromBase64UrlStrict(signaturePart),
  );
  if (!valid) return { ok: false, reason: "bad_signature" };

  if (claims.v !== EDGE_ASSERTION_VERSION) return { ok: false, reason: "bad_version" };
  if (claims.iss !== options.issuer) return { ok: false, reason: "wrong_issuer" };
  if (claims.aud !== options.audience) return { ok: false, reason: "wrong_audience" };

  const now = options.now ?? Math.floor(Date.now() / 1000);
  const skew = options.skewSeconds ?? 30;
  if (typeof claims.exp !== "number" || claims.exp + skew <= now)
    return { ok: false, reason: "expired" };
  if (typeof claims.iat !== "number" || claims.iat - skew > now) {
    return { ok: false, reason: "not_yet_valid" };
  }

  return { ok: true, claims };
}

/**
 * Public JWK for a JWKS document, so a third party can verify without sharing anything.
 *
 * Returned as a plain object rather than `JsonWebKey`: the DOM lib's type is not consistent across the runtimes
 * this module targets, and the value is serialised immediately anyway.
 */
export async function edgeAssertionJwk(
  publicKey: CryptoKey,
  keyId: string,
): Promise<Record<string, unknown>> {
  return exportPublicJwk(publicKey, keyId);
}

export function assertionClaimsExpiry(nowSeconds: number, lifetimeSeconds = 60): number {
  return nowSeconds + lifetimeSeconds;
}
