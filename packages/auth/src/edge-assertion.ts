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
 * Runtime note: uses only `globalThis.crypto.subtle`, `btoa`/`atob` and `TextEncoder`, all present in both the
 * Workers runtime and Node ≥ 20. Ed25519 is supported by Workers (Secure Curves) and Node's WebCrypto.
 */

export const EDGE_ASSERTION_HEADER = "x-noname-assertion";
export const EDGE_ASSERTION_VERSION = 1;
export const EDGE_ASSERTION_ALG = "Ed25519" as const;

export type EdgeAssertionClaims = {
  /** Envelope version. A verifier rejects what it does not understand rather than guessing. */
  v: typeof EDGE_ASSERTION_VERSION;
  iss: string;
  aud: string;
  /** Absent for an anonymous caller. */
  org: string | null;
  sub: string | null;
  /** Roles from the *verified* token, never from a request header or body. */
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

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/**
 * A real `ArrayBuffer` copy.
 *
 * WebCrypto's `BufferSource` requires an `ArrayBuffer`-backed view, while `Uint8Array` is generic over
 * `ArrayBufferLike`; passing the view directly fails type-checking in a lib that is strict about this. Copying is
 * also safer: the caller cannot mutate the bytes while the runtime is signing them.
 */
function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

function encode(text: string): ArrayBuffer {
  return toArrayBuffer(new TextEncoder().encode(text));
}

/** PKCS#8 DER, base64 — the format Vault and Wrangler secrets carry. */
export async function importEdgePrivateKey(pkcs8Base64: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "pkcs8",
    toArrayBuffer(fromBase64Url(pkcs8Base64.replace(/\+/g, "-").replace(/\//g, "_"))),
    { name: EDGE_ASSERTION_ALG },
    false,
    ["sign"],
  );
}

/** SPKI DER, base64. Public by definition; safe to ship in env or serve over JWKS. */
export async function importEdgePublicKey(spkiBase64: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "spki",
    toArrayBuffer(fromBase64Url(spkiBase64.replace(/\+/g, "-").replace(/\//g, "_"))),
    { name: EDGE_ASSERTION_ALG },
    true,
    ["verify"],
  );
}

/** Same key, from a JWKS document entry. The wire format the origin actually consumes. */
export async function importEdgePublicKeyJwk(jwk: JsonWebKey): Promise<CryptoKey> {
  return crypto.subtle.importKey("jwk", jwk, { name: EDGE_ASSERTION_ALG }, true, ["verify"]);
}

export async function signEdgeAssertion(
  claims: EdgeAssertionClaims,
  privateKey: CryptoKey,
  keyId: string,
): Promise<string> {
  const header = toBase64Url(
    new TextEncoder().encode(JSON.stringify({ alg: EDGE_ASSERTION_ALG, typ: "JWT", kid: keyId })),
  );
  const payload = toBase64Url(new TextEncoder().encode(JSON.stringify(claims)));
  const signingInput = `${header}.${payload}`;
  const signature = await crypto.subtle.sign(
    { name: EDGE_ASSERTION_ALG },
    privateKey,
    encode(signingInput),
  );
  return `${signingInput}.${toBase64Url(new Uint8Array(signature))}`;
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
    header = JSON.parse(new TextDecoder().decode(fromBase64Url(headerPart)));
    claims = JSON.parse(new TextDecoder().decode(fromBase64Url(payloadPart)));
  } catch {
    return { ok: false, reason: "bad_header" };
  }

  if (header.alg !== EDGE_ASSERTION_ALG) return { ok: false, reason: "unsupported_alg" };
  if (options.keyId && header.kid !== options.keyId) return { ok: false, reason: "wrong_key_id" };

  const valid = await crypto.subtle.verify(
    { name: EDGE_ASSERTION_ALG },
    publicKey,
    toArrayBuffer(fromBase64Url(signaturePart)),
    encode(`${headerPart}.${payloadPart}`),
  );
  // Signature first: nothing in the payload may be trusted before this passes.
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
  // `exportKey` is typed as `ArrayBuffer | JsonWebKey` for any format; "jwk" is always the object form.
  const jwk = (await crypto.subtle.exportKey("jwk", publicKey)) as unknown as Record<
    string,
    unknown
  >;
  return { ...jwk, kid: keyId, use: "sig", alg: EDGE_ASSERTION_ALG };
}

export function assertionClaimsExpiry(nowSeconds: number, lifetimeSeconds = 60): number {
  return nowSeconds + lifetimeSeconds;
}
