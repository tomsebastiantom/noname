import { describe, expect, it } from "vitest";
import {
  base64UrlToText,
  fromBase64,
  fromBase64UrlStrict,
  isCanonicalBase64Url,
  textToBase64Url,
  toBase64Url,
} from "./base64";
import {
  exportPublicJwk,
  generateKeyPair,
  importPrivateKeyPkcs8,
  importPublicKeyJwk,
  importPublicKeySpki,
  signBytes,
  verifyBytes,
} from "./ed25519";
import { createKeyId, isKeyActive, isValidKeyId } from "./keys";

describe("base64 helpers", () => {
  it("round-trips bytes through base64url", () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 251, 252, 253, 254, 255]);
    expect(Array.from(fromBase64(toBase64Url(bytes)))).toEqual(Array.from(bytes));
  });

  it("accepts every pasted spelling for key material", () => {
    // Operators paste values from Vault and openssl, which use the standard alphabet and padding.
    expect(Array.from(fromBase64("+/8="))).toEqual([0xfb, 0xff]);
    expect(Array.from(fromBase64("-_8"))).toEqual([0xfb, 0xff]);
    expect(Array.from(fromBase64("+/8"))).toEqual([0xfb, 0xff]);
  });

  it("decodes a signature only in canonical base64url", () => {
    // A signature field has one spelling: several spellings would make a byte comparison of the stored value unsafe.
    expect(Array.from(fromBase64UrlStrict("-_8"))).toEqual([0xfb, 0xff]);
    for (const nonCanonical of ["+/8=", "+/8", "-_8=", "a"]) {
      expect(() => fromBase64UrlStrict(nonCanonical)).toThrow(/base64url/);
    }
  });

  it("recognises canonical base64url without decoding it", () => {
    expect(isCanonicalBase64Url("-_8")).toBe(true);
    expect(isCanonicalBase64Url("+/8=")).toBe(false);
    expect(isCanonicalBase64Url("a")).toBe(false);
  });

  it("round-trips text", () => {
    const text = '{"claim":"café — ünïcode"}';
    expect(base64UrlToText(textToBase64Url(text))).toBe(text);
  });

  it("produces no padding, as JWS requires", () => {
    expect(toBase64Url(new TextEncoder().encode("a"))).not.toContain("=");
  });
});

describe("Ed25519 primitive", () => {
  it("signs and verifies with a generated pair", async () => {
    const pair = await generateKeyPair();
    const privateKey = await importPrivateKeyPkcs8(pair.privateKeyPkcs8);
    const publicKey = await importPublicKeySpki(pair.publicKeySpki);
    const payload = new TextEncoder().encode('{"a":1}');

    const signature = await signBytes(privateKey, payload);

    expect(await verifyBytes(publicKey, payload, signature)).toBe(true);
  });

  it("verifies through the JWK import path the origin uses", async () => {
    const pair = await generateKeyPair();
    const publicKey = await importPublicKeySpki(pair.publicKeySpki);
    const jwk = await exportPublicJwk(publicKey, "ed25519:test");
    const fromJwk = await importPublicKeyJwk(jwk as JsonWebKey);

    const privateKey = await importPrivateKeyPkcs8(pair.privateKeyPkcs8);
    const payload = new TextEncoder().encode("hello");
    const signature = await signBytes(privateKey, payload);

    expect(await verifyBytes(fromJwk, payload, signature)).toBe(true);
    expect(jwk).toMatchObject({ kty: "OKP", crv: "Ed25519", kid: "ed25519:test", use: "sig" });
    expect(jwk.d).toBeUndefined();
  });

  it("rejects a tampered payload and a foreign key", async () => {
    const first = await generateKeyPair();
    const second = await generateKeyPair();
    const payload = new TextEncoder().encode("original");
    const signature = await signBytes(await importPrivateKeyPkcs8(first.privateKeyPkcs8), payload);

    const tampered = new TextEncoder().encode("original!");
    expect(
      await verifyBytes(await importPublicKeySpki(first.publicKeySpki), tampered, signature),
    ).toBe(false);
    expect(
      await verifyBytes(await importPublicKeySpki(second.publicKeySpki), payload, signature),
    ).toBe(false);
  });

  it("returns false rather than throwing on a malformed signature", async () => {
    const pair = await generateKeyPair();
    const publicKey = await importPublicKeySpki(pair.publicKeySpki);

    expect(
      await verifyBytes(publicKey, new TextEncoder().encode("x"), new Uint8Array([1, 2, 3])),
    ).toBe(false);
  });
});

describe("key identifiers", () => {
  it("uses one shape, carrying the generation day", () => {
    const kid = createKeyId(new Date("2026-11-21T10:00:00Z"));

    expect(kid).toMatch(/^ed25519:2026-11-21-[0-9a-f]{8}$/);
    expect(isValidKeyId(kid)).toBe(true);
  });

  it("is unique per call", () => {
    expect(createKeyId()).not.toBe(createKeyId());
  });

  it("rejects a hand-made identifier", () => {
    expect(isValidKeyId("edge-key")).toBe(false);
    expect(isValidKeyId("ed25519:prod")).toBe(false);
  });
});

describe("key lifecycle", () => {
  const base = { validFrom: "2026-11-01T00:00:00Z" };

  it("is active after validFrom and before retireAt", () => {
    expect(isKeyActive(base, new Date("2026-11-15T00:00:00Z"))).toBe(true);
    expect(
      isKeyActive({ ...base, retireAt: "2026-12-01T00:00:00Z" }, new Date("2026-11-15T00:00:00Z")),
    ).toBe(true);
  });

  it("is inactive before validFrom and after retireAt", () => {
    expect(isKeyActive(base, new Date("2026-10-31T23:59:59Z"))).toBe(false);
    expect(
      isKeyActive({ ...base, retireAt: "2026-11-02T00:00:00Z" }, new Date("2026-11-02T00:00:00Z")),
    ).toBe(false);
  });

  it("treats a malformed validFrom as inactive rather than assuming validity", () => {
    expect(isKeyActive({ validFrom: "yesterday" })).toBe(false);
  });
});
