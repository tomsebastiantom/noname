import { describe, expect, it, vi } from "vitest";
import {
  createOrgSigningKey,
  createStaticSigner,
  createVaultSigner,
  DSSE_PAYLOAD_TYPE,
  dssePae,
  signPayload,
  verifyPayloadSignature,
} from "./signing";

const PAYLOAD = new TextEncoder().encode('{"a":1}');

describe("DSSE PAE", () => {
  it("matches the specified encoding exactly", () => {
    // "DSSEv1" SP len(type) SP type SP len(payload) SP payload
    expect(dssePae(DSSE_PAYLOAD_TYPE, Buffer.from("hello")).toString()).toBe(
      "DSSEv1 28 application/vnd.in-toto+json 5 hello",
    );
  });

  it("distinguishes payloads that would concatenate identically without length prefixes", () => {
    const a = dssePae("x", Buffer.from("ab"));
    const b = dssePae("xa", Buffer.from("b"));
    expect(a.equals(b)).toBe(false);
  });
});

describe("per-org Ed25519 keys", () => {
  it("generates a key pair that signs and verifies", () => {
    const key = createOrgSigningKey(new Date("2026-11-20T00:00:00Z"));

    expect(key.keyId).toMatch(/^ed25519:/);
    expect(key.algorithm).toBe("ed25519");

    const signed = signPayload(key, PAYLOAD);
    expect(
      verifyPayloadSignature({
        payload: PAYLOAD,
        signature: signed.signature,
        publicKeySpki: signed.publicKey,
      }),
    ).toBe(true);
  });

  it("rejects a tampered payload", () => {
    const key = createOrgSigningKey();
    const signed = signPayload(key, PAYLOAD);

    expect(
      verifyPayloadSignature({
        payload: new TextEncoder().encode('{"a":2}'),
        signature: signed.signature,
        publicKeySpki: signed.publicKey,
      }),
    ).toBe(false);
  });

  it("rejects a signature from a different org key", () => {
    const alice = createOrgSigningKey();
    const bob = createOrgSigningKey();
    const signed = signPayload(alice, PAYLOAD);

    expect(
      verifyPayloadSignature({
        payload: PAYLOAD,
        signature: signed.signature,
        publicKeySpki: bob.publicKeySpki,
      }),
    ).toBe(false);
  });

  it("rejects a malformed public key instead of throwing", () => {
    expect(
      verifyPayloadSignature({ payload: PAYLOAD, signature: "AAAA", publicKeySpki: "not-base64" }),
    ).toBe(false);
  });

  it("static signer signs through the same path as the service uses", async () => {
    const key = createOrgSigningKey();
    const signer = createStaticSigner(key);

    const signed = await signer.sign({ orgId: "org-a", payload: PAYLOAD });
    expect(signed?.keyId).toBe(key.keyId);
    expect(signed?.signature).toBe(signPayload(key, PAYLOAD).signature);
  });
});

describe("Vault signer", () => {
  const config = { addr: "http://vault:8200", token: "t", mount: "secret", pathPrefix: "noname" };

  function vaultResponse(key: ReturnType<typeof createOrgSigningKey>) {
    return {
      ok: true,
      async json() {
        return {
          data: {
            data: {
              keyId: key.keyId,
              privateKeyPkcs8: key.privateKeyPkcs8,
              publicKeySpki: key.publicKeySpki,
              validFrom: key.validFrom,
            },
          },
        };
      },
    } as unknown as Response;
  }

  it("loads the org key from its own Vault path and caches it", async () => {
    const key = createOrgSigningKey();
    const mockFetch = vi.fn(async () => vaultResponse(key));
    const signer = createVaultSigner(config, {
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    await signer.sign({ orgId: "org-a", payload: PAYLOAD });
    await signer.sign({ orgId: "org-a", payload: PAYLOAD });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0]?.[0]).toBe(
      "http://vault:8200/v1/secret/data/noname/orgs/org-a/attestation/signing",
    );
  });

  it("throws rather than silently producing an unsigned record when the org has no key", async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 404 }) as unknown as Response);
    const signer = createVaultSigner(config, { fetchImpl: fetchImpl as unknown as typeof fetch });

    await expect(signer.sign({ orgId: "org-b", payload: PAYLOAD })).rejects.toThrow(
      /no attesting key for org org-b/,
    );
  });

  it("rejects a key document that is missing fields", async () => {
    const fetchImpl = vi.fn(
      async () =>
        ({
          ok: true,
          async json() {
            return { data: { data: { keyId: "ed25519:x" } } };
          },
        }) as unknown as Response,
    ) as unknown as typeof fetch;

    const signer = createVaultSigner(config, { fetchImpl });
    await expect(signer.sign({ orgId: "org-c", payload: PAYLOAD })).rejects.toThrow(/malformed/);
  });
});
