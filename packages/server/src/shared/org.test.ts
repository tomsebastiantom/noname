import { type EdgeAssertionClaims, importEdgePrivateKey, signEdgeAssertion } from "@noname/auth";
import { Hono } from "hono";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getAssertedIdentity } from "../domains/auth/edge-assertion";
import { orgMiddleware } from "./org";

/**
 * Integration of the stage 2 assertion with the middleware every request passes through.
 *
 * The interesting cases are not "valid token works" but the three that a real deployment hits: a token for another
 * org, a token we cannot verify, and no token at all (rolling deploy / local dev).
 */

const KID = "ed25519:org-test";
const ISSUER = "https://edge.test";
const AUDIENCE = "https://api.test";

let privateKey: CryptoKey;

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  privateKey = await importEdgePrivateKey(
    Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64"),
  );
  process.env.EDGE_ASSERTION_PUBLIC_KEYS = JSON.stringify({
    [KID]: Buffer.from(await crypto.subtle.exportKey("spki", pair.publicKey)).toString("base64"),
  });
  process.env.EDGE_ASSERTION_ISSUER = ISSUER;
  process.env.EDGE_ASSERTION_AUDIENCE = AUDIENCE;
  delete process.env.WORKER_SERVER_SECRET;
});

beforeEach(() => {
  // The middleware captures the HMAC secret at module load; nothing to reset per case beyond the header.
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
    v: 1,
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
    expect(await response.json()).toMatchObject({ error: /different organization/ });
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
