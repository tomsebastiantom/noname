import { isVerticalRole } from "@noname/auth";
import { beforeAll, describe, expect, it } from "vitest";
import app from "./app";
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

/**
 * D-001c — the wiring, not just the function.
 *
 * Every other test calls `registerEdgeVerticalManifests()` itself, so deleting the call from `app.ts` left
 * them green while the deployed edge silently stopped asserting vertical role keys (a missing
 * registration is a silent drop, not an error). This file imports the wrangler entry's module for its own
 * tests and **never calls the register function**: the only way `commerce:operator` is a known role here
 * is the module-load call in `app.ts`.
 */
describe("edge vertical declarations at module load", () => {
  it("knows the declared vertical roles without a test registering them", () => {
    expect(isVerticalRole("commerce:operator")).toBe(true);
    expect(isVerticalRole("commerce:viewer")).toBe(true);
    // Undeclared keys stay unassertable.
    expect(isVerticalRole("commerce:ghost")).toBe(false);
  });
});
