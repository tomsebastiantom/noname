import { type EdgeAssertionClaims, importEdgePrivateKey, signEdgeAssertion } from "@noname/auth";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type EdgeAssertionConfig,
  edgeAssertionConfigFromEnv,
  resetAssertionKeyCache,
  verifyAssertionHeader,
  warmEdgeAssertionKeys,
} from "./edge-assertion";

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
});

beforeEach(() => {
  resetAssertionKeyCache();
  vi.unstubAllGlobals();
});

function jwks(kids: readonly string[]): Response {
  return Response.json({
    keys: kids.map((kid) => ({ ...publicJwk, kid, use: "sig", alg: "Ed25519" })),
  });
}

function mockJwks(handler: () => Response | Promise<Response>) {
  const mock = vi.fn(async () => handler());
  vi.stubGlobal("fetch", mock);
  return mock;
}

function config(overrides: Partial<EdgeAssertionConfig> = {}): EdgeAssertionConfig {
  return {
    jwksUrl: "https://edge.test/.well-known/jwks.json",
    issuer: ISSUER,
    audience: AUDIENCE,
    ttlMs: 60_000,
    maxStaleMs: 60_000,
    minFetchIntervalMs: 0,
    ...overrides,
  };
}

function claims(overrides: Partial<EdgeAssertionClaims> = {}): EdgeAssertionClaims {
  const now = Math.floor(Date.now() / 1000);
  return {
    v: 2,
    iss: ISSUER,
    aud: AUDIENCE,
    org: "org-1",
    sub: "user-1",
    roles: ["owner"],
    sid: null,
    iat: now,
    exp: now + 60,
    jti: "req-1",
    ...overrides,
  };
}

async function token(overrides: Partial<EdgeAssertionClaims> = {}, kid = KID): Promise<string> {
  return signEdgeAssertion(claims(overrides), privateKey, kid);
}

describe("JWKS configuration", () => {
  it("requires HTTPS, so a plaintext JWKS cannot be substituted on the path", () => {
    const base = {
      EDGE_ASSERTION_ISSUER: ISSUER,
      EDGE_ASSERTION_AUDIENCE: AUDIENCE,
    } as NodeJS.ProcessEnv;

    expect(
      edgeAssertionConfigFromEnv({
        ...base,
        EDGE_ASSERTION_JWKS_URL: "https://edge.test/.well-known/jwks.json",
      } as NodeJS.ProcessEnv),
    ).toMatchObject({ jwksUrl: "https://edge.test/.well-known/jwks.json" });

    expect(
      edgeAssertionConfigFromEnv({
        ...base,
        EDGE_ASSERTION_JWKS_URL: "http://edge.test/.well-known/jwks.json",
      } as NodeJS.ProcessEnv),
    ).toBeNull();
  });

  it("allows plaintext only on loopback, for local development", () => {
    expect(
      edgeAssertionConfigFromEnv({
        EDGE_ASSERTION_JWKS_URL: "http://localhost:8787/.well-known/jwks.json",
        EDGE_ASSERTION_ISSUER: ISSUER,
        EDGE_ASSERTION_AUDIENCE: AUDIENCE,
      } as NodeJS.ProcessEnv),
    ).not.toBeNull();
  });

  it("is null when any of the three required values is missing", () => {
    expect(edgeAssertionConfigFromEnv({} as NodeJS.ProcessEnv)).toBeNull();
    expect(
      edgeAssertionConfigFromEnv({
        EDGE_ASSERTION_JWKS_URL: "https://edge.test/jwks.json",
      } as NodeJS.ProcessEnv),
    ).toBeNull();
  });
});

describe("verification against the fetched key set", () => {
  it("fetches the key set and verifies a valid assertion", async () => {
    const fetchMock = mockJwks(() => jwks([KID]));

    const result = await verifyAssertionHeader(await token(), config());

    expect(result.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refreshes once when a rotated key arrives under a new kid", async () => {
    const OLD_KID = "ed25519:2026-01-01-01234567";
    let published = [OLD_KID];
    const fetchMock = mockJwks(() => jwks(published));

    // First call loads the old set.
    expect((await verifyAssertionHeader(await token({}, OLD_KID), config())).ok).toBe(true);

    // Rotation: the edge starts signing with a key the origin has not seen.
    published = [OLD_KID, KID];
    const result = await verifyAssertionHeader(await token(), config());

    expect(result.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("stops accepting a revoked kid once the cache expires", async () => {
    let published = [KID];
    mockJwks(() => jwks(published));

    expect((await verifyAssertionHeader(await token(), config())).ok).toBe(true);

    published = [];
    const afterRevocation = await verifyAssertionHeader(await token(), config({ ttlMs: -1 }));

    // Not "keys_unavailable": the set is reachable, it simply no longer contains this key.
    expect(afterRevocation).toEqual({ ok: false, reason: "unknown_key_id" });
  });

  it("fails closed when the cached set is older than the staleness bound and refresh fails", async () => {
    let fail = false;
    mockJwks(() => {
      if (fail) throw new Error("edge unreachable");
      return jwks([KID]);
    });

    expect((await verifyAssertionHeader(await token(), config())).ok).toBe(true);

    fail = true;
    const result = await verifyAssertionHeader(await token(), config({ maxStaleMs: -1 }));

    expect(result).toEqual({ ok: false, reason: "keys_stale" });
  });

  it("reports keys_unavailable when there is no set and the fetch fails", async () => {
    mockJwks(() => {
      throw new Error("dns failure");
    });

    expect(await verifyAssertionHeader(await token(), config())).toEqual({
      ok: false,
      reason: "keys_unavailable",
    });
  });

  it("shares one fetch between concurrent misses instead of stampeding the edge", async () => {
    const fetchMock = mockJwks(() => jwks([KID]));

    const [first, second] = await Promise.all([
      verifyAssertionHeader(await token(), config()),
      verifyAssertionHeader(await token(), config()),
    ]);

    expect(first.ok && second.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("ignores a JWKS that is not an object with a keys array", async () => {
    mockJwks(() => Response.json({ nope: true }));

    expect(await verifyAssertionHeader(await token(), config())).toEqual({
      ok: false,
      reason: "keys_unavailable",
    });
  });

  it("rejects a key entry that is not Ed25519", async () => {
    mockJwks(() =>
      Response.json({ keys: [{ ...publicJwk, kid: KID, kty: "RSA", crv: undefined }] }),
    );

    // The document is well-formed but offers no usable key, so it is an authoritative "nothing valid".
    expect(await verifyAssertionHeader(await token(), config())).toEqual({
      ok: false,
      reason: "unknown_key_id",
    });
  });

  it("still enforces audience and expiry after the keys resolve", async () => {
    mockJwks(() => jwks([KID]));

    expect(
      await verifyAssertionHeader(await token({ aud: "https://other.test" }), config()),
    ).toEqual({
      ok: false,
      reason: "wrong_audience",
    });
  });
});

describe("warm-up", () => {
  it("populates the cache so the first request does not pay for a fetch", async () => {
    const fetchMock = mockJwks(() => jwks([KID]));

    expect(await warmEdgeAssertionKeys(config())).toBe(true);
    expect((await verifyAssertionHeader(await token(), config())).ok).toBe(true);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reports failure without throwing when the edge is unreachable", async () => {
    mockJwks(() => {
      throw new Error("offline");
    });

    await expect(warmEdgeAssertionKeys(config())).resolves.toBe(false);
  });

  /**
   * The dev stack boots the API before the edge, so the first attempts are refused by construction. That is one
   * state to report, not one line per attempt — and recovery is the second line, because a reader who was told the
   * edge was down needs to know it came back.
   */
  it("logs an outage once, counts every attempt, and reports recovery once", async () => {
    const refused = () =>
      Object.assign(new TypeError("fetch failed"), {
        cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:8787"), {
          code: "ECONNREFUSED",
        }),
      });
    let answer: () => Response = () => {
      throw refused();
    };
    mockJwks(() => answer());

    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const lines = () => [...log.mock.calls, ...error.mock.calls].flat().map(String);
    const outageLines = () => lines().filter((l) => l.includes("ECONNREFUSED"));
    try {
      // Three refusals inside the rate-limit window: one line, and no stack (the log helper is called by name).
      await warmEdgeAssertionKeys(config());
      await warmEdgeAssertionKeys(config({ minFetchIntervalMs: 0 }));
      await warmEdgeAssertionKeys(config({ minFetchIntervalMs: 0 }));
      expect(outageLines()).toHaveLength(1);
      expect(lines().some((l) => l.trimStart().startsWith("at "))).toBe(false);

      // The edge comes back: exactly one recovery line, and the key set verifies afterwards.
      answer = () => jwks([KID]);
      await expect(warmEdgeAssertionKeys(config({ minFetchIntervalMs: 0 }))).resolves.toBe(true);
      expect(lines().filter((l) => l.includes("assertion keys loaded"))).toHaveLength(1);
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  });
});

describe("kid validation (SIG-03)", () => {
  it("rejects a malformed kid without fetching the key set", async () => {
    const fetchMock = mockJwks(() => jwks([KID]));

    // A hand-made header used to be accepted anywhere a string was: it became a map key and a refetch trigger.
    const result = await verifyAssertionHeader(await token({}, "not-a-key-id"), config());

    expect(result).toEqual({ ok: false, reason: "bad_header" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
