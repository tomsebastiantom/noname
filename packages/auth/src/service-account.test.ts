import { generateKeyPairSync, verify } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildServiceAccountAssertion,
  createServiceAccountToken,
  type FetchLike,
  requestServiceAccountToken,
  resetServiceAccountTokenCacheForTests,
  type ServiceAccountKey,
} from "./service-account";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const key: ServiceAccountKey = {
  type: "serviceaccount",
  keyId: "key-1",
  key: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
  userId: "agent-user-42",
};
const issuer = "http://localhost:8080";

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function fetchStub(body: unknown, status = 200) {
  return vi.fn(async () => response(body, status)) as unknown as FetchLike;
}

afterEach(() => {
  resetServiceAccountTokenCacheForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("buildServiceAccountAssertion", () => {
  it("signs iss/sub/aud/kid and verifies against the public key", () => {
    const assertion = buildServiceAccountAssertion(key, issuer, 1_700_000_000);
    const [header, payload, signature] = assertion.split(".");
    expect(JSON.parse(Buffer.from(header!, "base64url").toString())).toMatchObject({
      alg: "RS256",
      kid: "key-1",
    });
    expect(JSON.parse(Buffer.from(payload!, "base64url").toString())).toMatchObject({
      iss: "agent-user-42",
      sub: "agent-user-42",
      aud: issuer,
      iat: 1_700_000_000,
      exp: 1_700_000_300,
    });
    expect(
      verify(
        "RSA-SHA256",
        Buffer.from(`${header}.${payload}`),
        publicKey,
        Buffer.from(signature!, "base64url"),
      ),
    ).toBe(true);
  });

  it("honours the assertion TTL the eval worker needs for a sweep", () => {
    const assertion = buildServiceAccountAssertion(key, issuer, 1_700_000_000, 600);
    const payload = JSON.parse(Buffer.from(assertion.split(".")[1]!, "base64url").toString()) as {
      iat: number;
      exp: number;
    };
    expect(payload.exp - payload.iat).toBe(600);
  });
});

describe("requestServiceAccountToken", () => {
  it("posts a jwt-bearer grant and returns the access token", async () => {
    const fetchImpl = fetchStub({
      access_token: "actor-token",
      expires_in: 300,
      token_type: "Bearer",
    });

    const result = await requestServiceAccountToken({ issuer, key }, fetchImpl);

    expect(result).toMatchObject({
      ok: true,
      accessToken: "actor-token",
      expiresIn: 300,
      tokenType: "Bearer",
    });
    const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(url).toBe("http://localhost:8080/oauth/v2/token");
    const body = (init as RequestInit).body as URLSearchParams;
    expect(body.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    expect(body.get("assertion")).toBeTruthy();
    expect(body.get("scope")).toBe("openid");
  });

  it("returns a typed failure instead of throwing on a non-2xx response", async () => {
    const fetchImpl = fetchStub(
      { error: "invalid_grant", error_description: "bad assertion" },
      400,
    );

    const result = await requestServiceAccountToken({ issuer, key }, fetchImpl);

    expect(result).toMatchObject({
      ok: false,
      status: 400,
      errorCode: "invalid_grant",
      description: "bad assertion",
    });
    if (result.ok) throw new Error("expected a failure");
    expect(result.message).toBe("HTTP 400 invalid_grant: bad assertion");
  });

  it("treats a 2xx without an access token as a contract failure", async () => {
    const result = await requestServiceAccountToken({ issuer, key }, fetchStub({}));

    expect(result).toMatchObject({ ok: false, status: 200, description: "no access_token" });
  });

  it("reports an undecodable error body instead of dropping it", async () => {
    const fetchImpl = vi.fn(
      async () => new Response("<html>bad gateway</html>", { status: 502 }),
    ) as unknown as FetchLike;

    const result = await requestServiceAccountToken({ issuer, key }, fetchImpl);

    expect(result).toMatchObject({
      ok: false,
      status: 502,
      bodyDecoded: false,
      description: null,
      message: "HTTP 502",
    });
  });
});

describe("createServiceAccountToken", () => {
  it("requests the project audience and returns the service account's user id", async () => {
    const fetchImpl = fetchStub({ access_token: "sweep-token", expires_in: 600 });
    vi.stubGlobal("fetch", fetchImpl);

    const result = await createServiceAccountToken({ key, issuer, projectId: "proj-1" });

    expect(result).toEqual({ accessToken: "sweep-token", userId: "agent-user-42" });
    const body = (
      (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![1] as RequestInit
    ).body as URLSearchParams;
    expect(body.get("scope")).toBe("openid profile urn:zitadel:iam:org:project:id:proj-1:aud");
  });

  it("reuses a cached token until 30s before expiry", async () => {
    const fetchImpl = fetchStub({ access_token: "sweep-token", expires_in: 600 });
    vi.stubGlobal("fetch", fetchImpl);

    await createServiceAccountToken({ key, issuer, projectId: "proj-1" });
    await createServiceAccountToken({ key, issuer, projectId: "proj-1" });

    expect(fetchImpl as unknown as ReturnType<typeof vi.fn>).toHaveBeenCalledTimes(1);
  });

  it("keeps one cache entry per key and project", async () => {
    const fetchImpl = fetchStub({ access_token: "sweep-token", expires_in: 600 });
    vi.stubGlobal("fetch", fetchImpl);

    await createServiceAccountToken({ key, issuer, projectId: "proj-1" });
    await createServiceAccountToken({ key, issuer, projectId: "proj-2" });

    expect(fetchImpl as unknown as ReturnType<typeof vi.fn>).toHaveBeenCalledTimes(2);
  });

  it("caches until 30 s before the token's own expiry, not the requested TTL", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-05T00:00:00Z"));
    // Requested TTL is 600 s, but ZITADEL says this token lives 60 s: the cache must follow the IdP.
    const fetchImpl = fetchStub({ access_token: "short-token", expires_in: 60 });
    vi.stubGlobal("fetch", fetchImpl);
    const calls = fetchImpl as unknown as ReturnType<typeof vi.fn>;

    await createServiceAccountToken({ key, issuer, projectId: "proj-1" });

    vi.advanceTimersByTime(29_000);
    await createServiceAccountToken({ key, issuer, projectId: "proj-1" });
    expect(calls).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(2_000);
    await createServiceAccountToken({ key, issuer, projectId: "proj-1" });
    expect(calls).toHaveBeenCalledTimes(2);
  });

  it("falls back to the requested TTL when the IdP omits expires_in", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-05T00:00:00Z"));
    const fetchImpl = fetchStub({ access_token: "no-expiry-token" });
    vi.stubGlobal("fetch", fetchImpl);
    const calls = fetchImpl as unknown as ReturnType<typeof vi.fn>;

    await createServiceAccountToken({ key, issuer, projectId: "proj-1" });
    vi.advanceTimersByTime(500_000);
    await createServiceAccountToken({ key, issuer, projectId: "proj-1" });
    expect(calls).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(100_000);
    await createServiceAccountToken({ key, issuer, projectId: "proj-1" });
    expect(calls).toHaveBeenCalledTimes(2);
  });

  it("throws the worker-facing message when the exchange is rejected", async () => {
    vi.stubGlobal(
      "fetch",
      fetchStub({ error: "invalid_grant", error_description: "bad assertion" }, 400),
    );

    const error = await createServiceAccountToken({ key, issuer, projectId: "proj-1" }).catch(
      (cause: unknown) => cause,
    );

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      "service-account token exchange failed: 400 bad assertion",
    );
  });
});
