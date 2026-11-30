import { describe, expect, it } from "vitest";
import { catalogPackSignatureInput, type SignedPack, verifyCatalogPack } from "./catalog-pack";

/**
 * EXT-02: the manifest hash was a cache key, never a control. A pack is signed by the build service and the client
 * verifies it before registering the remote.
 */
async function fixture() {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const spki = btoa(
    String.fromCharCode(
      ...new Uint8Array((await crypto.subtle.exportKey("spki", pair.publicKey)) as ArrayBuffer),
    ),
  );
  const sign = async (pack: SignedPack) => {
    const signature = await crypto.subtle.sign(
      "Ed25519",
      pair.privateKey,
      catalogPackSignatureInput(pack) as unknown as BufferSource,
    );
    const bytes = new Uint8Array(signature);
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  };
  return { spki, sign };
}

const pack: SignedPack = {
  name: "org-1",
  hash: "sha256:abc123",
  version: 7,
};

describe("catalog pack integrity", () => {
  it("verifies a signature made by the trusted key", async () => {
    const { spki, sign } = await fixture();
    const signed = {
      ...pack,
      signature: { keyId: "ed25519:2026-11-30-abcd1234", value: await sign(pack) },
    };

    await expect(verifyCatalogPack(signed, spki)).resolves.toEqual({ ok: true });
  });

  it("refuses a signature over different content", async () => {
    const { spki, sign } = await fixture();
    const signed = {
      ...pack,
      hash: "sha256:tampered",
      signature: { keyId: "ed25519:2026-11-30-abcd1234", value: await sign(pack) },
    };

    await expect(verifyCatalogPack(signed, spki)).resolves.toEqual({
      ok: false,
      reason: "bad_signature",
    });
  });

  it("refuses an unsigned pack when a key is pinned", async () => {
    const { spki } = await fixture();
    await expect(verifyCatalogPack(pack, spki)).resolves.toEqual({
      ok: false,
      reason: "unsigned",
    });
  });

  it("reports no_key rather than silently accepting when the deployment has not pinned one", async () => {
    await expect(verifyCatalogPack(pack, null)).resolves.toEqual({ ok: false, reason: "no_key" });
  });

  it("binds the version, so a replay under a new version fails", async () => {
    const { spki, sign } = await fixture();
    const signed = {
      ...pack,
      version: 8,
      signature: { keyId: "ed25519:2026-11-30-abcd1234", value: await sign(pack) },
    };

    await expect(verifyCatalogPack(signed, spki)).resolves.toEqual({
      ok: false,
      reason: "bad_signature",
    });
  });
});
