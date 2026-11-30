import { ED25519 } from "@noname/signing";
import { describe, expect, it, vi } from "vitest";
import {
  createOrgSigningKey,
  createStaticSigner,
  createVaultSigner,
  DSSE_PAYLOAD_TYPE,
  dssePae,
  type OrgSigningKey,
  signPayload,
  verifyPayloadSignature,
} from "./signing";

const PAYLOAD = new TextEncoder().encode('{"a":1}');

describe("DSSE PAE", () => {
  it("matches the specified encoding exactly", () => {
    // "DSSEv1" SP len(type) SP type SP len(payload) SP payload
    expect(
      new TextDecoder().decode(dssePae(DSSE_PAYLOAD_TYPE, new TextEncoder().encode("hello"))),
    ).toBe("DSSEv1 28 application/vnd.in-toto+json 5 hello");
  });

  it("distinguishes payloads that would concatenate identically without length prefixes", () => {
    const a = dssePae("x", new TextEncoder().encode("ab"));
    const b = dssePae("xa", new TextEncoder().encode("b"));
    expect(Array.from(a)).not.toEqual(Array.from(b));
  });
});

describe("per-org Ed25519 keys", () => {
  it("generates a key pair that signs and verifies", async () => {
    const key = await createOrgSigningKey(new Date("2026-11-20T00:00:00Z"));

    expect(key.keyId).toMatch(/^ed25519:2026-11-20-[0-9a-f]{8}$/);
    expect(key.algorithm).toBe(ED25519);

    const signed = await signPayload(key, PAYLOAD);
    const valid = await verifyPayloadSignature({
      payload: PAYLOAD,
      signature: signed.signature,
      publicKeySpki: signed.publicKey,
    });

    expect(valid).toBe(true);
  });

  it("rejects a tampered payload", async () => {
    const key = await createOrgSigningKey();
    const signed = await signPayload(key, PAYLOAD);

    const valid = await verifyPayloadSignature({
      payload: new TextEncoder().encode('{"a":2}'),
      signature: signed.signature,
      publicKeySpki: signed.publicKey,
    });

    expect(valid).toBe(false);
  });

  it("rejects a signature from a different org key", async () => {
    const alice = await createOrgSigningKey();
    const bob = await createOrgSigningKey();
    const signed = await signPayload(alice, PAYLOAD);

    const valid = await verifyPayloadSignature({
      payload: PAYLOAD,
      signature: signed.signature,
      publicKeySpki: bob.publicKeySpki,
    });

    expect(valid).toBe(false);
  });

  it("rejects a malformed public key instead of throwing", async () => {
    const valid = await verifyPayloadSignature({
      payload: PAYLOAD,
      signature: "AAAA",
      publicKeySpki: "not-base64",
    });

    expect(valid).toBe(false);
  });

  it("static signer signs through the same path as the service uses", async () => {
    const key = await createOrgSigningKey();
    const signer = createStaticSigner(key);

    const signed = await signer.sign({ orgId: "org-a", payload: PAYLOAD });
    const direct = await signPayload(key, PAYLOAD);

    expect(signed?.keyId).toBe(key.keyId);
    // Ed25519 is deterministic: the same key and bytes must produce the same signature.
    expect(signed?.signature).toBe(direct.signature);
  });
});

describe("Vault signer", () => {
  const config = { addr: "http://vault:8200", token: "t", mount: "secret", pathPrefix: "noname" };

  function vaultResponse(key: OrgSigningKey) {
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
    const key = await createOrgSigningKey();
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
