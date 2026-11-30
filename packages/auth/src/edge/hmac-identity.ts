/**
 * The edge→origin identity HMAC — one implementation for every signer and the verifier.
 *
 * The payload used to be `orgId:userId:role` with no timestamp, so a captured set of headers replayed forever
 * (WRK-04). It now includes an issue time and the verifier enforces a window; signing and verification live here
 * so the worker (WebCrypto), the API (Node) and the internal tools (seeding, eval, CLI) cannot drift.
 */
export const HMAC_IDENTITY_MAX_SKEW_SECONDS = 300;

export const HMAC_HEADER = "x-auth-hmac";
export const HMAC_ISSUED_AT_HEADER = "x-auth-iat";

export type HmacIdentity = {
  orgId: string;
  userId: string;
  role: string;
};

export type HmacVerification =
  | { ok: true }
  | { ok: false; reason: "missing" | "malformed" | "stale" | "mismatch" };

/** Canonical signed string. Any signer that does not use this function will be rejected. */
export function hmacIdentityPayload(identity: HmacIdentity, issuedAtSeconds: number): string {
  return `${identity.orgId}:${identity.userId}:${identity.role}:${issuedAtSeconds}`;
}

async function importKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index++)
    binary += String.fromCharCode(bytes[index] ?? 0);
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** Sign the identity for one request. Returns the headers the origin expects. */
export async function signHmacIdentity(
  identity: HmacIdentity,
  secret: string,
  options: { issuedAtSeconds?: number } = {},
): Promise<Record<string, string>> {
  if (!secret) throw new Error("Refusing to sign an edge identity without a secret");
  const issuedAt = options.issuedAtSeconds ?? Math.floor(Date.now() / 1000);
  const key = await importKey(secret);
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(hmacIdentityPayload(identity, issuedAt)),
  );
  return {
    "x-org-id": identity.orgId,
    "x-user-id": identity.userId,
    "x-role": identity.role,
    [HMAC_ISSUED_AT_HEADER]: String(issuedAt),
    [HMAC_HEADER]: base64(new Uint8Array(signature)),
  };
}

/**
 * Verify a presented identity. A missing or unparseable issue time is a failure, not a legacy request: accepting
 * untimestamped signatures would keep the replay hole open for anyone who kept an old capture.
 */
export async function verifyHmacIdentity(
  identity: HmacIdentity,
  presentedHmac: string,
  presentedIssuedAt: string | undefined,
  secret: string,
  options: { nowSeconds?: number; maxSkewSeconds?: number } = {},
): Promise<HmacVerification> {
  if (!secret) return { ok: false, reason: "missing" };
  if (!presentedHmac) return { ok: false, reason: "missing" };
  if (!presentedIssuedAt) return { ok: false, reason: "malformed" };

  const issuedAt = Number(presentedIssuedAt);
  if (!Number.isSafeInteger(issuedAt) || issuedAt <= 0) return { ok: false, reason: "malformed" };

  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const maxSkew = options.maxSkewSeconds ?? HMAC_IDENTITY_MAX_SKEW_SECONDS;
  if (Math.abs(now - issuedAt) > maxSkew) return { ok: false, reason: "stale" };

  try {
    const key = await importKey(secret);
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      fromBase64(presentedHmac),
      new TextEncoder().encode(hmacIdentityPayload(identity, issuedAt)),
    );
    return valid ? { ok: true } : { ok: false, reason: "mismatch" };
  } catch {
    return { ok: false, reason: "mismatch" };
  }
}
