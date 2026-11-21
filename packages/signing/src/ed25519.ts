import { fromBase64, toArrayBuffer, toBase64Url } from "./base64";

/**
 * Ed25519 over WebCrypto, runtime-neutral.
 *
 * One implementation for both key families — edge identity assertions and release attestations — because two
 * independent Ed25519 paths are two places to get byte handling, key formats or algorithms wrong. The *keys* stay
 * separate (see docs/2026-11-21/KEY-MANAGEMENT.md); only the primitive is shared.
 *
 * Formats: Workers import PKCS#8 and SPKI and explicitly do not support raw private-key import, so every helper
 * here takes those encodings — the ones an operator can actually produce from our key script or from Vault.
 */

export const ED25519 = "Ed25519" as const;

export async function importPrivateKeyPkcs8(base64: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "pkcs8",
    toArrayBuffer(fromBase64(base64)),
    { name: ED25519 },
    false,
    ["sign"],
  );
}

export async function importPublicKeySpki(base64: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "spki",
    toArrayBuffer(fromBase64(base64)),
    { name: ED25519 },
    true,
    ["verify"],
  );
}

/** JWKS entries travel as JWK; the origin consumes this form directly. */
export async function importPublicKeyJwk(jwk: JsonWebKey): Promise<CryptoKey> {
  return crypto.subtle.importKey("jwk", jwk, { name: ED25519 }, true, ["verify"]);
}

export async function signBytes(privateKey: CryptoKey, data: Uint8Array): Promise<Uint8Array> {
  const signature = await crypto.subtle.sign({ name: ED25519 }, privateKey, toArrayBuffer(data));
  return new Uint8Array(signature);
}

export async function verifyBytes(
  publicKey: CryptoKey,
  data: Uint8Array,
  signature: Uint8Array,
): Promise<boolean> {
  try {
    return await crypto.subtle.verify(
      { name: ED25519 },
      publicKey,
      toArrayBuffer(signature),
      toArrayBuffer(data),
    );
  } catch {
    // A malformed signature or key is a failed verification, not a crash in the caller.
    return false;
  }
}

/** Generates a pair in the encodings the runtimes accept and the operator stores. */
export async function generateKeyPair(): Promise<{
  privateKeyPkcs8: string;
  publicKeySpki: string;
}> {
  const pair = (await crypto.subtle.generateKey({ name: ED25519 }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;

  const pkcs8 = await crypto.subtle.exportKey("pkcs8", pair.privateKey);
  const spki = await crypto.subtle.exportKey("spki", pair.publicKey);

  return {
    privateKeyPkcs8: toBase64Url(new Uint8Array(pkcs8 as ArrayBuffer)),
    publicKeySpki: toBase64Url(new Uint8Array(spki as ArrayBuffer)),
  };
}

/** Public JWK for a JWKS document. Typed loosely: the DOM lib's `JsonWebKey` is not consistent across runtimes. */
export async function exportPublicJwk(
  publicKey: CryptoKey,
  keyId?: string,
): Promise<Record<string, unknown>> {
  const jwk = (await crypto.subtle.exportKey("jwk", publicKey)) as unknown as Record<
    string,
    unknown
  >;
  return keyId ? { ...jwk, kid: keyId, use: "sig", alg: ED25519 } : { ...jwk };
}
