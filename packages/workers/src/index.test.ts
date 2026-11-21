import { beforeAll, describe, expect, it } from "vitest";
import app from "./index";
import type { Env } from "./types";

const KID = "ed25519:jwks-test";

/** `Buffer` is not in the Workers type environment; the tests use web primitives. */
function b64(buffer: ArrayBuffer): string {
  let binary = "";
  for (const byte of new Uint8Array(buffer)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

let env: Env;

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  env = {
    API_ORIGIN: "https://api.test",
    WORKER_SERVER_SECRET: "secret",
    EDGE_ASSERTION_PRIVATE_KEY: b64(
      (await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as unknown as ArrayBuffer,
    ),
    EDGE_ASSERTION_PUBLIC_KEY: b64(
      (await crypto.subtle.exportKey("spki", pair.publicKey)) as unknown as ArrayBuffer,
    ),
    EDGE_ASSERTION_KID: KID,
    EDGE_ASSERTION_ISSUER: "https://edge.test",
    EDGE_ASSERTION_AUDIENCE: "https://api.test",
  } as unknown as Env;
});

describe("GET /.well-known/jwks.json", () => {
  it("serves the verification key so a third party can check assertions", async () => {
    const response = await app.request("/.well-known/jwks.json", {}, env);

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("max-age");
    const body = (await response.json()) as { keys: Array<Record<string, unknown>> };
    expect(body.keys).toHaveLength(1);
    expect(body.keys[0]).toMatchObject({ kid: KID, kty: "OKP", crv: "Ed25519", use: "sig" });
    expect(body.keys[0]?.d).toBeUndefined();
  });

  it("404s when the deployment has not configured assertions", async () => {
    const response = await app.request("/.well-known/jwks.json", {}, {
      API_ORIGIN: "https://api.test",
      WORKER_SERVER_SECRET: "secret",
    } as unknown as Env);

    expect(response.status).toBe(404);
  });
});
