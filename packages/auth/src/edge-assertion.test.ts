import { beforeAll, describe, expect, it } from "vitest";
import {
  assertionClaimsExpiry,
  EDGE_ASSERTION_VERSION,
  type EdgeAssertionClaims,
  edgeAssertionJwk,
  importEdgePrivateKey,
  importEdgePublicKey,
  signEdgeAssertion,
  verifyEdgeAssertion,
} from "./edge-assertion";

const ISSUER = "https://edge.test";
const AUDIENCE = "https://api.test";
const KID = "ed25519:2026-11";

const NOW = 1_763_712_000; // 2026-11-21T12:00:00Z

/** `Buffer` is not in this package's type environment (the target is the Workers runtime), so use web primitives. */
function b64(buffer: ArrayBuffer): string {
  let binary = "";
  for (const byte of new Uint8Array(buffer)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function textToBase64Url(text: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

let privateKey: CryptoKey;
let publicKey: CryptoKey;

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  privateKey = await importEdgePrivateKey(
    b64(await crypto.subtle.exportKey("pkcs8", pair.privateKey)),
  );
  publicKey = await importEdgePublicKey(b64(await crypto.subtle.exportKey("spki", pair.publicKey)));
});

function claims(overrides: Partial<EdgeAssertionClaims> = {}): EdgeAssertionClaims {
  return {
    v: EDGE_ASSERTION_VERSION,
    iss: ISSUER,
    aud: AUDIENCE,
    org: "org-1",
    sub: "user-1",
    roles: ["owner", "editor"],
    sid: "session-1",
    iat: NOW,
    exp: assertionClaimsExpiry(NOW),
    jti: "req-1",
    ...overrides,
  };
}

async function token(overrides: Partial<EdgeAssertionClaims> = {}): Promise<string> {
  return signEdgeAssertion(claims(overrides), privateKey, KID);
}

const verifyOptions = { issuer: ISSUER, audience: AUDIENCE, keyId: KID, now: NOW + 10 };

describe("edge assertion — round trip", () => {
  it("verifies a freshly minted assertion and returns its claims", async () => {
    const result = await verifyEdgeAssertion(await token(), publicKey, verifyOptions);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.claims).toMatchObject({
        org: "org-1",
        sub: "user-1",
        roles: ["owner", "editor"],
        aud: AUDIENCE,
      });
    }
  });

  it("accepts an anonymous assertion (no subject, no roles)", async () => {
    const result = await verifyEdgeAssertion(
      await token({ sub: null, org: null, roles: [] }),
      publicKey,
      verifyOptions,
    );

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.claims.roles).toEqual([]);
  });
});

describe("edge assertion — rejects", () => {
  it("a tampered payload", async () => {
    const parts = (await token()).split(".");
    const forgedPayload = textToBase64Url(JSON.stringify(claims({ roles: ["platform_operator"] })));
    const forged = `${parts[0]}.${forgedPayload}.${parts[2]}`;

    expect(await verifyEdgeAssertion(forged, publicKey, verifyOptions)).toEqual({
      ok: false,
      reason: "bad_signature",
    });
  });

  it("an expired assertion, even within the skew window edge", async () => {
    const result = await verifyEdgeAssertion(await token(), publicKey, {
      ...verifyOptions,
      now: NOW + 61 + 30,
    });
    expect(result).toEqual({ ok: false, reason: "expired" });
  });

  it("an assertion from the future beyond skew", async () => {
    const result = await verifyEdgeAssertion(
      await token({ iat: NOW + 120, exp: NOW + 180 }),
      publicKey,
      verifyOptions,
    );
    expect(result).toEqual({ ok: false, reason: "not_yet_valid" });
  });

  it("the wrong audience, so a token for another service cannot be replayed", async () => {
    expect(
      await verifyEdgeAssertion(
        await token({ aud: "https://other.test" }),
        publicKey,
        verifyOptions,
      ),
    ).toEqual({
      ok: false,
      reason: "wrong_audience",
    });
  });

  it("the wrong issuer", async () => {
    expect(
      await verifyEdgeAssertion(
        await token({ iss: "https://staging.test" }),
        publicKey,
        verifyOptions,
      ),
    ).toEqual({
      ok: false,
      reason: "wrong_issuer",
    });
  });

  it("an unexpected key id", async () => {
    expect(
      await verifyEdgeAssertion(await token(), publicKey, {
        ...verifyOptions,
        keyId: "ed25519:other",
      }),
    ).toEqual({ ok: false, reason: "wrong_key_id" });
  });

  it("an unsupported algorithm before attempting verification", async () => {
    const header = textToBase64Url(JSON.stringify({ alg: "none", typ: "JWT", kid: KID }));
    const payload = textToBase64Url(JSON.stringify(claims()));

    expect(await verifyEdgeAssertion(`${header}.${payload}.`, publicKey, verifyOptions)).toEqual({
      ok: false,
      reason: "unsupported_alg",
    });
  });

  it("the old v1 envelope, whose roles were not org-filtered", async () => {
    const result = await verifyEdgeAssertion(
      await token({ v: 1 as unknown as typeof EDGE_ASSERTION_VERSION }),
      publicKey,
      verifyOptions,
    );
    expect(result).toEqual({ ok: false, reason: "bad_version" });
  });

  it("a malformed token", async () => {
    expect(await verifyEdgeAssertion("not-a-token", publicKey, verifyOptions)).toEqual({
      ok: false,
      reason: "malformed",
    });
  });

  it("a signature from a different key", async () => {
    const other = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    const otherPrivate = await importEdgePrivateKey(
      b64(await crypto.subtle.exportKey("pkcs8", other.privateKey)),
    );

    const foreign = await signEdgeAssertion(claims(), otherPrivate, KID);
    expect(await verifyEdgeAssertion(foreign, publicKey, verifyOptions)).toEqual({
      ok: false,
      reason: "bad_signature",
    });
  });
});

describe("edge assertion — JWKS", () => {
  it("exports a public JWK suitable for a JWKS document", async () => {
    const jwk = await edgeAssertionJwk(publicKey, KID);

    expect(jwk).toMatchObject({ kid: KID, use: "sig", alg: "Ed25519", kty: "OKP", crv: "Ed25519" });
    expect(jwk.d).toBeUndefined();
  });
});
