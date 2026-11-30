/**
 * Pack-integrity verification for the catalog loader (EXT-02).
 *
 * The manifest's `hash` was only ever a cache key: whatever the URL served was executed, and the uploader's 16-hex
 * digest was never compared with anything downloaded. A pack is now signed by the build service over
 * `(name, version, hash)`, and the client verifies that signature against a pinned public key **before** it registers
 * the remote — so a pack not signed by a trusted key cannot be registered.
 *
 * Lives beside the edge-assertion verifier: both are "verify bytes against a public key", and this package already
 * owns that primitive for both runtimes. The input is structural so this package needs no wire-type dependency.
 */
import { fromBase64UrlStrict, importPublicKeySpki, verifyBytes } from "@noname/signing";

/** The part of a catalog remote that is signed. */
export type SignedPack = {
  name: string;
  hash: string;
  version: number | string;
  signature?: { keyId: string; value: string };
};

export type PackVerification =
  | { ok: true }
  | { ok: false; reason: "unsigned" | "no_key" | "bad_signature" | "malformed" };

/** The bytes signed: unambiguous because every field is length-prefixed. */
export function catalogPackSignatureInput(pack: SignedPack): Uint8Array {
  const version = String(pack.version);
  const tuple = `${pack.name.length}:${pack.name}${version.length}:${version}${pack.hash.length}:${pack.hash}`;
  return new TextEncoder().encode(`catalog-pack/v1\n${tuple}`);
}

/**
 * Verify a pack's signature.
 *
 * `pinnedKeySpki` is the deployment's trusted pack key. Without one, verification is not enabled: the deployment has
 * not configured an integrity policy, and silently accepting every pack would be worse than refusing to load.
 */
export async function verifyCatalogPack(
  pack: SignedPack,
  pinnedKeySpki: string | null,
): Promise<PackVerification> {
  if (!pinnedKeySpki) return { ok: false, reason: "no_key" };
  if (!pack.signature) return { ok: false, reason: "unsigned" };

  try {
    const publicKey = await importPublicKeySpki(pinnedKeySpki);
    const signature = fromBase64UrlStrict(pack.signature.value);
    const valid = await verifyBytes(publicKey, catalogPackSignatureInput(pack), signature);
    return valid ? { ok: true } : { ok: false, reason: "bad_signature" };
  } catch {
    return { ok: false, reason: "malformed" };
  }
}
