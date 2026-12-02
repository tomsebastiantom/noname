import { catalogPackSignatureInput, type SignedPack } from "@noname/auth";
import { importPrivateKeyPkcs8, signBytes, toBase64Url } from "@noname/signing";
import { ServiceUnavailableError } from "../../kernel/errors/domain-error";

/**
 * The build service's pack signer (EXT-02).
 *
 * The pack is signed over `(name, version, hash)`, which the loader verifies against a public key pinned in the client
 * build. A deployment without the key writes unsigned entries; a client with a pinned key then refuses them, which is
 * the correct failure (an unsigned pack is not a pack the platform should execute).
 */
export type PackSigner = (
  pack: Omit<SignedPack, "signature">,
) => Promise<{ keyId: string; value: string }>;

export type PackSigningConfig = { privateKeyPkcs8: string; keyId: string };

export function packSigningConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): PackSigningConfig | null {
  const privateKeyPkcs8 = env.PACK_SIGNING_PRIVATE_KEY?.trim();
  const keyId = env.PACK_SIGNING_KID?.trim();
  if (!privateKeyPkcs8 && !keyId) return null;
  // Partial configuration is a deployment error, not a fallback: half a key means unsigned packs nobody notices.
  if (!privateKeyPkcs8 || !keyId) {
    throw new ServiceUnavailableError(
      "pack signing is partially configured: set both PACK_SIGNING_PRIVATE_KEY and PACK_SIGNING_KID, or neither",
    );
  }
  return { privateKeyPkcs8, keyId };
}

export function createPackSigner(config: PackSigningConfig): PackSigner {
  let cached: Promise<CryptoKey> | null = null;
  const privateKey = () => (cached ??= importPrivateKeyPkcs8(config.privateKeyPkcs8));

  return async (pack) => {
    const signature = await signBytes(await privateKey(), catalogPackSignatureInput(pack));
    return { keyId: config.keyId, value: toBase64Url(signature) };
  };
}
