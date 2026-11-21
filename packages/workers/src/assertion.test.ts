import { verifyEdgeAssertion } from "@noname/auth";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  edgeAssertionConfigured,
  edgeJwks,
  mintEdgeAssertion,
  resetEdgeAssertionCache,
} from "./assertion";
import type { Env } from "./types";

const KID = "ed25519:test";
const ISSUER = "https://edge.test";
const AUDIENCE = "https://api.test";

/** `Buffer` is not in the Workers type environment; the tests use web primitives, as the runtime does. */
function b64(buffer: ArrayBuffer): string {
  let binary = "";
  for (const byte of new Uint8Array(buffer)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function textFromBase64Url(value: string): string {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  return atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
}

function bytesFromBase64(value: string): Uint8Array {
  return new Uint8Array(
    textFromBase64Url(value)
      .split("")
      .map((char) => char.charCodeAt(0)),
  );
}

let baseEnv: Env;
let publicKeySpki: string;

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const pkcs8 = b64(
    (await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as unknown as ArrayBuffer,
  );
  publicKeySpki = b64(
    (await crypto.subtle.exportKey("spki", pair.publicKey)) as unknown as ArrayBuffer,
  );

  baseEnv = {
    API_ORIGIN: AUDIENCE,
    WORKER_SERVER_SECRET: "secret",
    EDGE_ASSERTION_PRIVATE_KEY: pkcs8,
    EDGE_ASSERTION_PUBLIC_KEY: publicKeySpki,
    EDGE_ASSERTION_KID: KID,
    EDGE_ASSERTION_ISSUER: ISSUER,
    EDGE_ASSERTION_AUDIENCE: AUDIENCE,
  } as unknown as Env;
});

beforeEach(() => {
  resetEdgeAssertionCache();
});

describe("edge assertion minting", () => {
  it("reports whether the deployment is configured", () => {
    expect(edgeAssertionConfigured(baseEnv)).toBe(true);
    expect(edgeAssertionConfigured({ API_ORIGIN: AUDIENCE } as unknown as Env)).toBe(false);
  });

  it("mints a verifiable assertion carrying org, subject and the full role set", async () => {
    const token = await mintEdgeAssertion(baseEnv, {
      orgId: "org-1",
      userId: "user-1",
      roles: ["owner", "editor"],
      sessionId: "session-1",
    });

    expect(token).toBeTruthy();
    const publicKey = await crypto.subtle.importKey(
      "spki",
      bytesFromBase64(publicKeySpki),
      { name: "Ed25519" },
      true,
      ["verify"],
    );

    const result = await verifyEdgeAssertion(token ?? "", publicKey, {
      issuer: ISSUER,
      audience: AUDIENCE,
      keyId: KID,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.claims).toMatchObject({
        v: 1,
        iss: ISSUER,
        aud: AUDIENCE,
        org: "org-1",
        sub: "user-1",
        roles: ["owner", "editor"],
        sid: "session-1",
      });
      // Per-request, not per-session.
      expect(result.claims.exp - result.claims.iat).toBe(60);
    }
  });

  it("uses a fresh request id per assertion", async () => {
    const first = await mintEdgeAssertion(baseEnv, { orgId: "o", userId: "u", roles: [] });
    const second = await mintEdgeAssertion(baseEnv, { orgId: "o", userId: "u", roles: [] });

    const idOf = (token: string) => JSON.parse(textFromBase64Url(token.split(".")[1] ?? "")).jti;
    expect(idOf(first ?? "")).not.toBe(idOf(second ?? ""));
  });

  it("returns null instead of throwing when the deployment is unconfigured", async () => {
    await expect(
      mintEdgeAssertion({ API_ORIGIN: AUDIENCE } as unknown as Env, {
        orgId: "o",
        userId: "u",
        roles: [],
      }),
    ).resolves.toBeNull();
  });
});

describe("edge JWKS", () => {
  it("publishes the public key with its key id", async () => {
    const jwks = await edgeJwks(baseEnv);

    expect(jwks?.keys).toHaveLength(1);
    expect(jwks?.keys[0]).toMatchObject({
      kid: KID,
      kty: "OKP",
      crv: "Ed25519",
      use: "sig",
      alg: "Ed25519",
    });
    expect(jwks?.keys[0]?.d).toBeUndefined();
  });

  it("returns null when unconfigured", async () => {
    expect(await edgeJwks({ API_ORIGIN: AUDIENCE } as unknown as Env)).toBeNull();
  });
});
