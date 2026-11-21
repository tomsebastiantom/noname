import { type EdgeAssertionClaims, importEdgePrivateKey, signEdgeAssertion } from "@noname/auth";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  type EdgeAssertionConfig,
  edgeAssertionConfigFromEnv,
  resetAssertionKeyCache,
  verifyAssertionHeader,
} from "./edge-assertion";

const KID = "ed25519:server-test";
const ISSUER = "https://edge.test";
const AUDIENCE = "https://api.test";
const NOW = 1_763_712_000;

let privateKey: CryptoKey;
let publicKeySpki: string;
let config: EdgeAssertionConfig;

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  privateKey = await importEdgePrivateKey(
    Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64"),
  );
  publicKeySpki = Buffer.from(await crypto.subtle.exportKey("spki", pair.publicKey)).toString(
    "base64",
  );

  // Built here, not at module scope: a module-level const would capture `publicKeySpki` before it exists.
  config = { keys: new Map([[KID, publicKeySpki]]), issuer: ISSUER, audience: AUDIENCE };
});

beforeEach(() => {
  resetAssertionKeyCache();
});

function claims(overrides: Partial<EdgeAssertionClaims> = {}): EdgeAssertionClaims {
  return {
    v: 1,
    iss: ISSUER,
    aud: AUDIENCE,
    org: "org-1",
    sub: "user-1",
    roles: ["owner"],
    sid: null,
    iat: NOW,
    exp: NOW + 60,
    jti: "req-1",
    ...overrides,
  };
}

describe("edge assertion config", () => {
  it("parses a key set so rotation can be additive", () => {
    const parsed = edgeAssertionConfigFromEnv({
      EDGE_ASSERTION_PUBLIC_KEYS: JSON.stringify({ k1: "spki-1", k2: "spki-2" }),
      EDGE_ASSERTION_ISSUER: ISSUER,
      EDGE_ASSERTION_AUDIENCE: AUDIENCE,
    } as NodeJS.ProcessEnv);

    expect(parsed?.keys.size).toBe(2);
    expect(parsed?.keys.get("k2")).toBe("spki-2");
  });

  it("is null when incomplete or malformed, rather than half-configured", () => {
    const base = {
      EDGE_ASSERTION_PUBLIC_KEYS: JSON.stringify({ k1: "spki" }),
      EDGE_ASSERTION_ISSUER: ISSUER,
      EDGE_ASSERTION_AUDIENCE: AUDIENCE,
    } as NodeJS.ProcessEnv;

    expect(
      edgeAssertionConfigFromEnv({ ...base, EDGE_ASSERTION_AUDIENCE: "" } as NodeJS.ProcessEnv),
    ).toBeNull();
    expect(
      edgeAssertionConfigFromEnv({
        ...base,
        EDGE_ASSERTION_PUBLIC_KEYS: "{}",
      } as NodeJS.ProcessEnv),
    ).toBeNull();
    expect(
      edgeAssertionConfigFromEnv({
        ...base,
        EDGE_ASSERTION_PUBLIC_KEYS: "not json",
      } as NodeJS.ProcessEnv),
    ).toBeNull();
  });
});

describe("verifying an assertion at the origin", () => {
  it("accepts a valid assertion and returns its claims", async () => {
    const token = await signEdgeAssertion(claims(), privateKey, KID);

    const result = await verifyAssertionHeader(token, config, { now: NOW + 10 });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.claims).toMatchObject({ org: "org-1", sub: "user-1", roles: ["owner"] });
    }
  });

  it("rejects an unknown key id instead of falling back to another key", async () => {
    const token = await signEdgeAssertion(claims(), privateKey, "ed25519:unknown");

    expect(await verifyAssertionHeader(token, config, { now: NOW + 10 })).toEqual({
      ok: false,
      reason: "unknown_key_id",
    });
  });

  it("rejects an expired assertion", async () => {
    const token = await signEdgeAssertion(claims(), privateKey, KID);

    expect(await verifyAssertionHeader(token, config, { now: NOW + 120 })).toEqual({
      ok: false,
      reason: "expired",
    });
  });

  it("rejects an assertion minted for another audience", async () => {
    const token = await signEdgeAssertion(claims({ aud: "https://other.test" }), privateKey, KID);

    expect(await verifyAssertionHeader(token, config, { now: NOW + 10 })).toEqual({
      ok: false,
      reason: "wrong_audience",
    });
  });

  it("rejects a tampered signature", async () => {
    const parts = (await signEdgeAssertion(claims(), privateKey, KID)).split(".");
    const tampered = `${parts[0]}.${parts[1]}.${"A".repeat(86)}`;

    expect(await verifyAssertionHeader(tampered, config, { now: NOW + 10 })).toEqual({
      ok: false,
      reason: "bad_signature",
    });
  });

  it("accepts the new key during a rotation and stops accepting the old one when it is removed", async () => {
    const next = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    const nextPrivate = await importEdgePrivateKey(
      Buffer.from(await crypto.subtle.exportKey("pkcs8", next.privateKey)).toString("base64"),
    );
    const nextPublic = Buffer.from(await crypto.subtle.exportKey("spki", next.publicKey)).toString(
      "base64",
    );

    const fromNext = await signEdgeAssertion(claims(), nextPrivate, "ed25519:next");
    const during = { ...config, keys: new Map([...config.keys, ["ed25519:next", nextPublic]]) };

    expect((await verifyAssertionHeader(fromNext, during, { now: NOW + 10 })).ok).toBe(true);
    expect(await verifyAssertionHeader(fromNext, config, { now: NOW + 10 })).toEqual({
      ok: false,
      reason: "unknown_key_id",
    });
  });
});
