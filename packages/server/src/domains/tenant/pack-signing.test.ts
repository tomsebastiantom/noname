import { catalogPackSignatureInput, verifyCatalogPack } from "@noname/auth";
import { generateKeyPair, importPublicKeySpki, verifyBytes } from "@noname/signing";
import { describe, expect, it } from "vitest";
import { createPackSigner, packSigningConfigFromEnv } from "./pack-signing";

/**
 * EXT-02's server half: the build service signs `(name, version, hash)` with one platform key, and the client-side
 * verifier accepts that signature. The test signs and verifies through the *same* functions both sides use, so the
 * tuple cannot drift.
 */
async function fixture() {
  const pair = await generateKeyPair();
  const config = {
    privateKeyPkcs8: pair.privateKeyPkcs8,
    keyId: "ed25519:2026-11-30-abcd1234",
  };
  return { pair, config };
}

describe("pack signing", () => {
  it("reads both environment values or none", () => {
    expect(packSigningConfigFromEnv({})).toBeNull();
    expect(
      packSigningConfigFromEnv({
        PACK_SIGNING_PRIVATE_KEY: "k",
        PACK_SIGNING_KID: "ed25519:2026-11-30-abcd1234",
      }),
    ).toEqual({ privateKeyPkcs8: "k", keyId: "ed25519:2026-11-30-abcd1234" });
  });

  it("refuses a half-configured deployment instead of writing unsigned packs", () => {
    expect(() => packSigningConfigFromEnv({ PACK_SIGNING_PRIVATE_KEY: "k" })).toThrow(
      /partially configured/,
    );
    expect(() => packSigningConfigFromEnv({ PACK_SIGNING_KID: "ed25519:x" })).toThrow(
      /partially configured/,
    );
  });

  it("signs a pack the client verifier accepts", async () => {
    const { pair, config } = await fixture();
    const pack = { name: "org-1", hash: "sha256:abc", version: 1 };

    const signature = await createPackSigner(config)(pack);
    expect(signature.keyId).toBe(config.keyId);

    await expect(verifyCatalogPack({ ...pack, signature }, pair.publicKeySpki)).resolves.toEqual({
      ok: true,
    });
  });

  it("produces a signature the client rejects after tampering", async () => {
    const { pair, config } = await fixture();
    const pack = { name: "org-1", hash: "sha256:abc", version: 1 };
    const signature = await createPackSigner(config)(pack);

    await expect(
      verifyCatalogPack({ ...pack, hash: "sha256:other", signature }, pair.publicKeySpki),
    ).resolves.toEqual({ ok: false, reason: "bad_signature" });
  });

  it("signs the bytes the verifier hashes, not a re-serialisation", async () => {
    const { pair, config } = await fixture();
    const pack = { name: "org-1", hash: "sha256:abc", version: 3 };
    const signature = await createPackSigner(config)(pack);

    // A different key id is fine — the verifier checks the signature, and the deployment pins the key.
    const publicKey = await importPublicKeySpki(pair.publicKeySpki);
    const valid = await verifyBytes(
      publicKey,
      catalogPackSignatureInput(pack),
      Uint8Array.from(atob(signature.value.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
        c.charCodeAt(0),
      ),
    );
    expect(valid).toBe(true);
  });
});
