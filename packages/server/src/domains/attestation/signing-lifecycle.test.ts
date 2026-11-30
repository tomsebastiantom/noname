import { describe, expect, it, vi } from "vitest";
import { createVaultSigner } from "./signing";

/**
 * SIG-03: the key lifecycle vocabulary was written ahead of any enforcement point — a key past `retireAt` still
 * signed, and a hand-made `kid` was accepted anywhere. These tests pin the two enforcement points.
 */
function signerWithVault(record: Record<string, unknown>) {
  const fetchMock = vi.fn(async () => Response.json({ data: { data: record } }));
  vi.stubGlobal("fetch", fetchMock);
  return createVaultSigner({
    addr: "http://vault.test",
    token: "t",
    mount: "secret",
    pathPrefix: "noname",
  });
}

const base = {
  keyId: "ed25519:2026-11-21-ab12cd34",
  privateKeyPkcs8: "unused-in-this-test",
  publicKeySpki: "unused-in-this-test",
  validFrom: "2020-01-01T00:00:00.000Z",
};

describe("attesting key lifecycle", () => {
  it("refuses to sign with a retired key", async () => {
    const signer = signerWithVault({ ...base, retireAt: "2021-01-01T00:00:00.000Z" });

    await expect(signer.sign({ orgId: "org-1", payload: new Uint8Array([1]) })).rejects.toThrow(
      /not active/,
    );
    vi.unstubAllGlobals();
  });

  it("refuses to sign with a key whose validFrom is in the future", async () => {
    const signer = signerWithVault({ ...base, validFrom: "2999-01-01T00:00:00.000Z" });

    await expect(signer.sign({ orgId: "org-1", payload: new Uint8Array([1]) })).rejects.toThrow(
      /not active/,
    );
    vi.unstubAllGlobals();
  });
});
