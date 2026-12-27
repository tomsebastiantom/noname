import { type EdgeAssertionClaims, importEdgePrivateKey, signEdgeAssertion } from "@noname/auth";
import { Hono } from "hono";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getAssertedIdentity, resetAssertionKeyCache } from "../domains/auth/http/middleware";
import { orgMiddleware } from "./org";

/**
 * Integration of the stage 2 assertion with the middleware every request passes through.
 *
 * The interesting cases are not "valid token works" but the three a real deployment hits: a token for another org,
 * a token we cannot verify, and no token at all (rolling deploy / local dev).
 */

const KID = "ed25519:2026-11-21-ab12cd34";
const ISSUER = "https://edge.test";
const AUDIENCE = "https://api.test";

let privateKey: CryptoKey;
let publicJwk: Record<string, unknown>;

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  privateKey = await importEdgePrivateKey(
    Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64"),
  );
  publicJwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as Record<string, unknown>;

  // The origin reads keys from the edge's public JWKS; one stub covers every case in this file.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({ keys: [{ ...publicJwk, kid: KID, use: "sig", alg: "Ed25519" }] }),
    ),
  );

  process.env.EDGE_ASSERTION_JWKS_URL = "https://edge.test/.well-known/jwks.json";
  process.env.EDGE_ASSERTION_ISSUER = ISSUER;
  process.env.EDGE_ASSERTION_AUDIENCE = AUDIENCE;
  delete process.env.WORKER_SERVER_SECRET;
});

beforeEach(() => {
  resetAssertionKeyCache();
});

function app() {
  const instance = new Hono();
  instance.use("*", orgMiddleware);
  instance.get("/probe", (c) => c.json({ asserted: getAssertedIdentity(c) }));
  return instance;
}

function claims(overrides: Partial<EdgeAssertionClaims> = {}): EdgeAssertionClaims {
  // Real clock: the middleware verifies against `Date.now()`, so a fixed past instant would simply be expired.
  const now = Math.floor(Date.now() / 1000);
  return {
    v: 2,
    iss: ISSUER,
    aud: AUDIENCE,
    org: "org-1",
    sub: "user-1",
    roles: ["owner", "editor"],
    sid: "session-1",
    iat: now,
    exp: now + 3600,
    jti: "req-1",
    ...overrides,
  };
}

async function probe(headers: Record<string, string>) {
  return app().request("http://api.test/probe", { headers });
}

describe("org middleware + identity assertion", () => {
  it("exposes the asserted identity to handlers", async () => {
    const token = await signEdgeAssertion(claims(), privateKey, KID);

    const response = await probe({ "x-org-id": "org-1", "x-noname-assertion": token });

    expect(response.status).toBe(200);
    const body = (await response.json()) as { asserted: { sub: string; roles: string[] } | null };
    expect(body.asserted).toMatchObject({ sub: "user-1", roles: ["owner", "editor"] });
  });

  it("refuses an assertion minted for a different organization", async () => {
    const token = await signEdgeAssertion(claims({ org: "org-2" }), privateKey, KID);

    const response = await probe({ "x-org-id": "org-1", "x-noname-assertion": token });

    expect(response.status).toBe(401);
    const body = (await response.json()) as { error: string };
    expect(body.error).toMatch(/different organization/);
  });

  it("refuses the old v1 assertion, whose roles were not org-filtered", async () => {
    // v2 is the D-005 filter-aware envelope. A new origin must not accept a v1 assertion from an
    // old edge (deploy edge first): otherwise the old edge's unfiltered roles would be expanded.
    const token = await signEdgeAssertion(claims({ v: 1 as unknown as 2 }), privateKey, KID);

    const response = await probe({ "x-org-id": "org-1", "x-noname-assertion": token });

    expect(response.status).toBe(401);
    const body = (await response.json()) as { error: string; reason: string };
    expect(body).toMatchObject({ reason: "bad_version" });
    expect(body.error).toMatch(/Invalid identity assertion/);
  });

  it("refuses an assertion it cannot verify rather than falling back to the HMAC identity", async () => {
    const token = await signEdgeAssertion(claims(), privateKey, "ed25519:unknown");

    const response = await probe({ "x-org-id": "org-1", "x-noname-assertion": token });

    expect(response.status).toBe(401);
  });

  it("still serves a request with no assertion (rolling deploy, local dev)", async () => {
    const response = await probe({ "x-org-id": "org-1", "x-user-id": "user-1", "x-role": "owner" });

    expect(response.status).toBe(200);
    const body = (await response.json()) as { asserted: unknown };
    expect(body.asserted).toBeNull();
  });
});
