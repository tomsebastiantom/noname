import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseToken } from "../auth";
import type { Env } from "../types";
import { createApiProxyRoutes } from "./proxy";
import { ROUTE_POLICIES } from "./route-manifest";

vi.mock("../auth", () => ({
  parseToken: vi.fn(),
  unauthenticatedResponse: vi.fn(() => Response.json({ error: "Unauthorized" }, { status: 401 })),
  validateJwt: vi.fn(),
}));
vi.mock("./resolve-proxy-org", () => ({
  resolveProxyOrg: vi.fn(async () => ({ kind: "resolved", orgId: "org-1" })),
}));

const env = {
  API_ORIGIN: "http://origin.test",
  WORKER_SERVER_SECRET: "worker-secret",
  ZITADEL_ISSUER: "https://issuer.test",
  ZITADEL_CLIENT_ID: "client-id",
} as unknown as Env;

function mockOrigin() {
  const fetchMock = vi.fn(async (..._args: [RequestInfo | URL, RequestInit?]) =>
    Response.json({ data: { ok: true } }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("API proxy optional authentication", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(parseToken).mockResolvedValue({ kind: "none" });
  });

  it("keeps storefront schema anonymously available with an empty signed identity", async () => {
    const fetchMock = mockOrigin();
    const app = createApiProxyRoutes();
    const response = await app.request("http://store.test/api/edge/schema/site-1", {}, env);

    expect(response.status).toBe(200);
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const headers = new Headers(init.headers);
    expect(headers.get("x-org-id")).toBe("org-1");
    expect(headers.get("x-user-id")).toBe("");
    expect(headers.has("Authorization")).toBe(false);
  });

  it("forwards an anonymous sendBeacon span batch with spoofed org/user stripped", async () => {
    const fetchMock = mockOrigin();
    const app = createApiProxyRoutes();
    const spans = [
      {
        traceId: "a".repeat(32),
        spanId: "b".repeat(16),
        sessionId: "0f8fad5b-d9cb-469f-a165-70867728950e",
        kind: "fetch",
        name: "fetch",
        startTimeMs: 1_700_000_000_000,
        durationMs: 10,
        status: "ok",
      },
    ];
    const response = await app.request(
      "http://store.test/api/analytics/spans",
      {
        method: "POST",
        // navigator.sendBeacon sends the JSON string as text/plain by default.
        headers: {
          "content-type": "text/plain;charset=UTF-8",
          "x-session-id": "0f8fad5b-d9cb-469f-a165-70867728950e",
        },
        body: JSON.stringify({ orgId: "spoof-org", userId: "spoof-user", spans }),
      },
      env,
    );

    expect(response.status).toBe(200);
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const headers = new Headers(init.headers);
    expect(headers.get("x-org-id")).toBe("org-1");
    expect(headers.get("x-user-id")).toBe("");
    expect(headers.has("Authorization")).toBe(false);
    expect(headers.get("x-session-id")).toBe("0f8fad5b-d9cb-469f-a165-70867728950e");
    expect(headers.get("content-type")).toContain("text/plain");
    expect(JSON.parse(String(init.body))).toEqual({ spans });
  });

  it("drops an invalid x-session-id instead of forwarding arbitrary header text", async () => {
    const fetchMock = mockOrigin();
    const app = createApiProxyRoutes();
    await app.request(
      "http://store.test/api/analytics/spans",
      {
        method: "POST",
        headers: {
          "content-type": "text/plain",
          "x-session-id": "not-a-uuid token=secret",
        },
        body: "{}",
      },
      env,
    );
    const headers = new Headers((fetchMock.mock.calls[0]?.[1] as RequestInit).headers);
    expect(headers.has("x-session-id")).toBe(false);
  });

  it("forwards a validated x-session-id on an authenticated route for span/error correlation", async () => {
    vi.mocked(parseToken).mockResolvedValue({
      kind: "ok",
      context: {
        orgId: "org-1",
        userId: "user-1",
        roleGrants: [{ roleKey: "admin", grantOrgIds: ["org-1"] }],
      },
    });
    const fetchMock = mockOrigin();
    const app = createApiProxyRoutes();
    const sessionId = "0f8fad5b-d9cb-469f-a165-70867728950e";
    await app.request(
      "http://store.test/api/documents/page",
      {
        headers: { Authorization: "Bearer user-token", "x-session-id": sessionId },
      },
      env,
    );
    const headers = new Headers((fetchMock.mock.calls[0]?.[1] as RequestInit).headers);
    expect(headers.get("x-session-id")).toBe(sessionId);
  });

  it("forwards the Cloudflare client address as x-client-address and ignores a client-supplied one", async () => {
    const fetchMock = mockOrigin();
    const app = createApiProxyRoutes();
    await app.request(
      "http://store.test/api/edge/schema/site-1",
      {
        headers: {
          // Cloudflare's platform header is the source; the client-supplied bucket name is never copied through.
          "cf-connecting-ip": "203.0.113.9",
          "x-client-address": "198.51.100.66",
        },
      },
      env,
    );

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const headers = new Headers(init.headers);
    expect(headers.get("x-client-address")).toBe("203.0.113.9");
  });

  it("carries an admin preview audience through to the origin unchanged", async () => {
    const fetchMock = mockOrigin();
    vi.mocked(parseToken).mockResolvedValue({
      kind: "ok",
      context: {
        orgId: "org-1",
        userId: "admin-1",
        roleGrants: [{ roleKey: "admin", grantOrgIds: ["org-1"] }],
      },
    });
    const app = createApiProxyRoutes();
    const response = await app.request(
      "http://store.test/api/edge/schema/site-1?url=%2F&previewAudience=vip",
      {
        headers: {
          Authorization: "Bearer admin-token",
          "x-session-id": "7f9ecf82-e3be-4fca-a3e7-4ccae491a530",
        },
      },
      env,
    );

    expect(response.status).toBe(200);
    const [target, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const headers = new Headers(init.headers);
    // RFC-PREVIEW-001: the edge is a pass-through for the override; authorization happens at the origin,
    // which resolves the caller's roles from the assertion rather than the (stripped) bearer token.
    expect(target).toBe("http://origin.test/api/edge/schema/site-1?url=%2F&previewAudience=vip");
    expect(headers.get("x-user-id")).toBe("admin-1");
    expect(headers.has("Authorization")).toBe(false);
  });

  it("validates optional JWT, signs an assertion, and forwards no bearer token", async () => {
    const fetchMock = mockOrigin();
    vi.mocked(parseToken).mockResolvedValue({
      kind: "ok",
      context: {
        orgId: "org-1",
        userId: "account-1",
        roleGrants: [{ roleKey: "customer", grantOrgIds: ["org-1"] }],
      },
    });
    const app = createApiProxyRoutes();
    const response = await app.request(
      "http://store.test/api/edge/schema/site-1?access_token=raw-query-token&locale=fr",
      {
        headers: {
          Authorization: "Bearer raw-header-token",
          "x-session-id": "7f9ecf82-e3be-4fca-a3e7-4ccae491a530",
        },
      },
      env,
    );

    expect(response.status).toBe(200);
    expect(parseToken).toHaveBeenCalledOnce();
    const [target, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const headers = new Headers(init.headers);
    expect(headers.get("x-user-id")).toBe("account-1");
    expect(headers.get("x-auth-hmac")).toBeTruthy();
    expect(headers.get("x-session-id")).toBe("7f9ecf82-e3be-4fca-a3e7-4ccae491a530");
    // The schema response is permission-projected, but the origin now resolves permissions from the edge-signed
    // identity assertion (docs/2026-11-21/RFC-EDGE-IDENTITY-ASSERTION.md), so the caller's bearer token no longer
    // crosses this hop. The assertion is additive here and absent when the deployment has not configured it.
    expect(headers.has("Authorization")).toBe(false);
    expect(target).toBe("http://origin.test/api/edge/schema/site-1?locale=fr");
  });

  it("forwards the browser session ID to authenticated render confirmation", async () => {
    const fetchMock = mockOrigin();
    vi.mocked(parseToken).mockResolvedValue({
      kind: "ok",
      context: {
        orgId: "org-1",
        userId: "account-1",
        roleGrants: [{ roleKey: "customer", grantOrgIds: ["org-1"] }],
      },
    });
    const app = createApiProxyRoutes();
    const response = await app.request(
      "http://store.test/api/edge/experience/rendered",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer account-token",
          "Content-Type": "application/json",
          "x-session-id": "7f9ecf82-e3be-4fca-a3e7-4ccae491a530",
        },
        body: JSON.stringify({ decisionId: "0ac94ef7-22b0-4a0d-8e5b-56c0d8a58f5c" }),
      },
      env,
    );

    expect(response.status).toBe(200);
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(new Headers(init.headers).get("x-session-id")).toBe(
      "7f9ecf82-e3be-4fca-a3e7-4ccae491a530",
    );
  });

  it("carries a signed-in capability checkout's credential to the origin, which authorizes it", async () => {
    const fetchMock = mockOrigin();
    vi.mocked(parseToken).mockResolvedValue({
      kind: "ok",
      context: {
        orgId: "org-1",
        userId: "account-1",
        roleGrants: [{ roleKey: "customer", grantOrgIds: ["org-1"] }],
      },
    });
    const app = createApiProxyRoutes();
    const response = await app.request(
      "http://store.test/api/capabilities/commerce.checkout",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Authorization: "Bearer checkout-token",
          "Idempotency-Key": "checkout-1",
        },
        body: JSON.stringify({ input: { instanceId: "cart-1" } }),
      },
      env,
    );

    expect(response.status).toBe(200);
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const headers = new Headers(init.headers);
    // E-06: a signed-in owner is authorized at the origin by re-verifying this token; without it the capability gate
    // saw a signed user id and no way to verify it, and answered 401 to every signed-in checkout.
    expect(headers.get("Authorization")).toBe("Bearer checkout-token");
    expect(headers.get("x-user-id")).toBe("account-1");
  });

  it("fails closed when an optional credential is supplied but invalid", async () => {
    const fetchMock = mockOrigin();
    const app = createApiProxyRoutes();
    const response = await app.request(
      "http://store.test/api/edge/schema/site-1",
      { headers: { Authorization: "Bearer invalid-token" } },
      env,
    );

    expect(response.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("preserves anonymous publishable-key capability calls", async () => {
    const fetchMock = mockOrigin();
    const app = createApiProxyRoutes();
    const response = await app.request(
      "http://store.test/api/capabilities/commerce.checkout",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-publishable-key": "public-key",
        },
        body: JSON.stringify({ input: {} }),
      },
      env,
    );

    expect(response.status).toBe(200);
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const headers = new Headers(init.headers);
    expect(headers.get("x-publishable-key")).toBe("public-key");
    expect(headers.get("x-user-id")).toBe("");
    expect(headers.has("Authorization")).toBe(false);
  });
});

/**
 * L60 round 3: the proxy forwards the body as a stream and rebuilds headers, so the origin's Content-Length fast path is
 * only reachable if the edge either refuses an oversized declared upload itself or passes a sane declared length on.
 */
describe("avatar upload declared length at the edge (L60)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(parseToken).mockResolvedValue({
      kind: "ok",
      context: {
        orgId: "org-1",
        userId: "user-1",
        roleGrants: [{ roleKey: "admin", grantOrgIds: ["org-1"] }],
      },
    });
  });

  it("refuses a declared upload over the cap before contacting the origin", async () => {
    const fetchMock = mockOrigin();

    const response = await createApiProxyRoutes().request(
      "http://store.test/api/auth/yogastore/me/avatar",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer user-token",
          "content-type": "multipart/form-data; boundary=l60",
          "content-length": String(6 * 1024 * 1024),
        },
        body: "x",
      },
      env,
    );

    expect(response.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("forwards a sane declared upload length so the origin's guard applies", async () => {
    const fetchMock = mockOrigin();

    const response = await createApiProxyRoutes().request(
      "http://store.test/api/auth/yogastore/me/avatar",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer user-token",
          "content-type": "multipart/form-data; boundary=l60",
          "content-length": String(1024 * 1024),
        },
        body: "x",
      },
      env,
    );

    expect(response.status).toBe(200);
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const headers = new Headers(init.headers);
    expect(headers.get("content-length")).toBe(String(1024 * 1024));
  });
});

/**
 * L60: the avatar read is declared public-with-optional-auth so the **origin** owns the tenant policy. These tests pin
 * both halves at the hop: an anonymous, cookie-less request reaches the origin (a public avatar must not 401 at the
 * edge), and a presented token is validated and forwarded because team mode is enforced by the origin.
 */
describe("public avatar read through the edge (L60)", () => {
  const AVATAR_URL = "http://store.test/api/auth/yogastore/users/user-1/avatar?v=v1";

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("lets an incognito, cookie-less read through with no identity and the path-resolved tenant", async () => {
    vi.mocked(parseToken).mockResolvedValue({ kind: "none" });
    const fetchMock = mockOrigin();

    const response = await createApiProxyRoutes().request(AVATAR_URL, { headers: {} }, env);

    expect(response.status).toBe(200);
    const [target, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const headers = new Headers(init.headers);
    expect(target).toBe("http://origin.test/api/auth/yogastore/users/user-1/avatar?v=v1");
    expect(headers.get("x-org-id")).toBe("org-1");
    expect(headers.get("x-user-id")).toBe("");
    expect(headers.has("authorization")).toBe(false);
  });

  it("validates a presented token and forwards it, so team mode can be enforced at the origin", async () => {
    vi.mocked(parseToken).mockResolvedValue({
      kind: "ok",
      context: {
        orgId: "org-1",
        userId: "user-1",
        roleGrants: [{ roleKey: "admin", grantOrgIds: ["org-1"] }],
      },
    });
    const fetchMock = mockOrigin();

    const response = await createApiProxyRoutes().request(
      AVATAR_URL,
      { headers: { Authorization: "Bearer user-token" } },
      env,
    );

    expect(response.status).toBe(200);
    expect(parseToken).toHaveBeenCalledOnce();
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const headers = new Headers(init.headers);
    expect(headers.get("x-user-id")).toBe("user-1");
    // The origin's read route checks the session itself; the edge must not turn this lane assertion-only.
    expect(headers.get("authorization")).toBe("Bearer user-token");
  });
});

/**
 * Audit 0.3 — regression coverage for the forged-JWT path (report 05 §7.3).
 *
 * The original chain was: a ROUTE_POLICIES entry skipped the edge JWT check, so a
 * token whose payload *claimed* `admin` was decoded and its claims were HMAC-signed
 * into `x-user-id`/`x-role`, and the origin trusts those headers as verified identity.
 *
 * The invariant is therefore: an unverifiable credential must never be trusted.
 * Iterating `ROUTE_POLICIES` (rather than a hand-picked list) means a newly added
 * public route is covered automatically; `samplePathFor` throws on a pattern it
 * cannot sample so an unsupported shape fails loudly instead of being skipped.
 */
describe("edge public routes never trust an unverifiable credential (audit 0.3)", () => {
  function samplePathFor(pattern: RegExp): string {
    const path = pattern.source
      .replace(/^\^/, "")
      .replace(/\$$/, "")
      .replace(/\\\//g, "/")
      // An optional trailing slash (`/?`) is path syntax, not a wildcard: sample without it.
      .replace(/\/\?/g, "")
      .replace(/\[\^\/\]\+/g, "sample")
      .replace(/\\\./g, ".")
      // Named captures (`(?<siteId>…)`) are part of the route manifest now; sample their body.
      .replace(/\(\?<[a-zA-Z]+>/g, "(")
      .replace(/\(/g, "")
      .replace(/\)/g, "");
    if (path.includes("[") || path.includes("\\") || /[(){}|^$*+?]/.test(path)) {
      throw new Error(`cannot derive a sample path from ${String(pattern)}; extend samplePathFor`);
    }
    return path;
  }

  /** Unsigned token asserting platform roles — the exact forged shape from report 05 §7.3. */
  function forgedRoleToken(): string {
    const part = (value: unknown) => {
      const bytes = new TextEncoder().encode(JSON.stringify(value));
      let binary = "";
      for (const byte of bytes) binary += String.fromCharCode(byte);
      return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    };
    return [
      part({ alg: "RS256", kid: "attacker", typ: "JWT" }),
      part({
        iss: "https://issuer.test",
        aud: "client-id",
        sub: "attacker",
        exp: Math.floor(Date.now() / 1000) + 3600,
        "urn:zitadel:iam:org:project:proj-1:roles": { admin: { "org-1": "Org" } },
        "urn:zitadel:iam:org:projects:roles": ["admin"],
      }),
      "forged-signature",
    ].join(".");
  }

  beforeEach(() => {
    vi.clearAllMocks();
    // A credential is presented, but it does not verify.
    vi.mocked(parseToken).mockResolvedValue({ kind: "none" });
  });

  for (const { method, pattern } of ROUTE_POLICIES) {
    const path = samplePathFor(pattern);

    it(`${method} ${path} does not sign forged role claims into identity`, async () => {
      const fetchMock = mockOrigin();
      const app = createApiProxyRoutes();
      const response = await app.request(
        `http://store.test${path}`,
        {
          method,
          headers: {
            Authorization: `Bearer ${forgedRoleToken()}`,
            "content-type": "application/json",
          },
          ...(method === "POST" ? { body: "{}" } : {}),
        },
        env,
      );

      // Fail closed, or forward anonymously — never trust the claims.
      if (response.status === 401) {
        expect(fetchMock).not.toHaveBeenCalled();
        return;
      }
      expect(response.status).toBe(200);
      const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
      const headers = new Headers(init.headers);
      // The invariant is that an unverified credential never becomes identity.
      // Forwarding the raw token is expected and safe: the origin verifies it
      // itself and actor-authenticated capabilities require it. An earlier
      // revision of this test asserted the header was absent, which encoded a
      // regression (it broke every commerce.orders.* call) as the desired state.
      expect(headers.get("x-user-id")).toBe("");
      expect(headers.get("x-role")).toBe("");
    });
  }

  it("rejects the forged token outright on the credential-meaningful routes", async () => {
    for (const [method, path] of [
      ["GET", "/api/edge/schema/site-1"],
      ["POST", "/api/capabilities/commerce.checkout"],
    ] as const) {
      const fetchMock = mockOrigin();
      const app = createApiProxyRoutes();
      const response = await app.request(
        `http://store.test${path}`,
        {
          method,
          headers: { Authorization: `Bearer ${forgedRoleToken()}` },
          ...(method === "POST" ? { body: "{}" } : {}),
        },
        env,
      );
      expect(response.status).toBe(401);
      expect(fetchMock).not.toHaveBeenCalled();
    }
  });
});
describe("API proxy upstream retry", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(parseToken).mockResolvedValue({ kind: "none" });
  });

  it("retries a GET when the upstream connection drops", async () => {
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new TypeError("fetch failed");
      return Response.json({ data: { ok: true } });
    });
    vi.stubGlobal("fetch", fetchMock);

    const app = createApiProxyRoutes();
    const response = await app.request("http://store.test/api/edge/schema/site-1", {}, env);

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not retry a POST: a write must not be replayed", async () => {
    // The upstream failure below is logged by design; silence it and assert it was reported.
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fetchMock = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    vi.stubGlobal("fetch", fetchMock);

    const app = createApiProxyRoutes();
    const response = await app.request(
      "http://store.test/api/analytics/track",
      { method: "POST", body: JSON.stringify({ event: "page.view" }) },
      env,
    );

    // One strategy for every route: 503 with a Retry-After instead of a bare 502 (WRK-07).
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBeTruthy();
    expect(await response.json()).toMatchObject({ code: "origin_unavailable" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // The line is structured now: the message is a field, and the request id comes with it (WRK-10).
    expect(String(errorSpy.mock.calls[0]?.[0])).toContain('"message":"upstream request failed"');
    expect(String(errorSpy.mock.calls[0]?.[0])).toContain('"requestId"');
    errorSpy.mockRestore();
  });
});

describe("API proxy auth-flow upstream timeout", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(parseToken).mockResolvedValue({ kind: "none" });
  });

  it("applies the configured auth-flow budget to a login POST", async () => {
    const fetchMock = mockOrigin();
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const app = createApiProxyRoutes();
    const response = await app.request(
      "http://store.test/api/auth/yogastore/login",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      },
      { ...env, AUTH_FLOW_UPSTREAM_TIMEOUT_MS: "45000" },
    );

    expect(response.status).toBe(200);
    expect(timeoutSpy).toHaveBeenCalledWith(expect.any(Function), 45_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    timeoutSpy.mockRestore();
  });

  it("keeps an ordinary POST on the generic origin budget", async () => {
    const fetchMock = mockOrigin();
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const app = createApiProxyRoutes();
    const response = await app.request(
      "http://store.test/api/analytics/track",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ event: "page.view" }),
      },
      { ...env, AUTH_FLOW_UPSTREAM_TIMEOUT_MS: "45000" },
    );

    expect(response.status).toBe(200);
    expect(timeoutSpy).toHaveBeenCalledWith(expect.any(Function), 10_000);
    expect(timeoutSpy).not.toHaveBeenCalledWith(expect.any(Function), 45_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    timeoutSpy.mockRestore();
  });
});

describe("API proxy agent-write upstream timeout (D-028)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(parseToken).mockResolvedValue({
      kind: "ok",
      context: {
        orgId: "org-1",
        userId: "user-1",
        roleGrants: [{ roleKey: "admin", grantOrgIds: ["org-1"] }],
      },
    });
  });

  it("applies the bounded agent-write budget to drafts/apply and publish-page", async () => {
    for (const path of [
      "/api/agents/runs/run-1/drafts/apply",
      "/api/agents/runs/run-1/publish-page",
    ]) {
      const fetchMock = mockOrigin();
      const timeoutSpy = vi.spyOn(globalThis, "setTimeout");
      const app = createApiProxyRoutes();
      const response = await app.request(
        `http://store.test${path}`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            Authorization: "Bearer admin-token",
          },
          body: "{}",
        },
        { ...env, AGENT_WRITE_UPSTREAM_TIMEOUT_MS: "45000" },
      );

      expect(response.status).toBe(200);
      expect(timeoutSpy).toHaveBeenCalledWith(expect.any(Function), 45_000);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      timeoutSpy.mockRestore();
    }
  });

  it("defaults agent writes to 30s when the env value is absent", async () => {
    const fetchMock = mockOrigin();
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const app = createApiProxyRoutes();
    const response = await app.request(
      "http://store.test/api/agents/runs/run-1/publish-page",
      {
        method: "POST",
        headers: { "content-type": "application/json", Authorization: "Bearer admin-token" },
        body: "{}",
      },
      env,
    );

    expect(response.status).toBe(200);
    expect(timeoutSpy).toHaveBeenCalledWith(expect.any(Function), 30_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    timeoutSpy.mockRestore();
  });

  it("keeps other agent requests and ordinary POSTs on the generic origin budget", async () => {
    for (const [method, path] of [
      ["GET", "/api/agents/runs/run-1/review"],
      ["POST", "/api/agents/tasks"],
      ["POST", "/api/analytics/track"],
    ] as const) {
      const fetchMock = mockOrigin();
      const timeoutSpy = vi.spyOn(globalThis, "setTimeout");
      const app = createApiProxyRoutes();
      const response = await app.request(
        `http://store.test${path}`,
        {
          method,
          headers: {
            "content-type": "application/json",
            Authorization: "Bearer admin-token",
          },
          ...(method === "POST" ? { body: "{}" } : {}),
        },
        { ...env, AGENT_WRITE_UPSTREAM_TIMEOUT_MS: "45000" },
      );

      expect(response.status).toBe(200);
      expect(timeoutSpy).toHaveBeenCalledWith(expect.any(Function), 10_000);
      expect(timeoutSpy).not.toHaveBeenCalledWith(expect.any(Function), 45_000);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      timeoutSpy.mockRestore();
    }
  });
});

describe("API proxy LLM provider-probe upstream timeout (D-044)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(parseToken).mockResolvedValue({
      kind: "ok",
      context: {
        orgId: "org-1",
        userId: "user-1",
        roleGrants: [{ roleKey: "admin", grantOrgIds: ["org-1"] }],
      },
    });
  });

  it("applies the bounded probe budget to synchronous create/rotate/test/preview", async () => {
    for (const path of [
      "/api/integrations/acme/llm/credentials",
      "/api/integrations/acme/llm/credentials/cred-1/rotate",
      "/api/integrations/acme/llm/credentials/cred-1/test",
      "/api/integrations/acme/llm/providers/prov-1/models:preview",
      "/api/platform/llm/credentials",
      "/api/platform/llm/credentials/cred-1/rotate",
      "/api/platform/llm/credentials/cred-1/test",
    ]) {
      const fetchMock = mockOrigin();
      const timeoutSpy = vi.spyOn(globalThis, "setTimeout");
      const app = createApiProxyRoutes();
      const response = await app.request(
        `http://store.test${path}`,
        {
          method: "POST",
          headers: { "content-type": "application/json", Authorization: "Bearer admin-token" },
          body: "{}",
        },
        { ...env, LLM_PROBE_UPSTREAM_TIMEOUT_MS: "50000" },
      );
      expect(response.status, path).toBe(200);
      expect(timeoutSpy).toHaveBeenCalledWith(expect.any(Function), 50_000);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      timeoutSpy.mockRestore();
    }
  });

  it("keeps the async model-refresh POST on the generic origin budget", async () => {
    const fetchMock = mockOrigin();
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const app = createApiProxyRoutes();
    const response = await app.request(
      "http://store.test/api/integrations/acme/llm/credentials/cred-1/models:refresh",
      {
        method: "POST",
        headers: { "content-type": "application/json", Authorization: "Bearer admin-token" },
        body: "{}",
      },
      { ...env, LLM_PROBE_UPSTREAM_TIMEOUT_MS: "50000" },
    );
    expect(response.status).toBe(200);
    expect(timeoutSpy).toHaveBeenCalledWith(expect.any(Function), 10_000);
    expect(timeoutSpy).not.toHaveBeenCalledWith(expect.any(Function), 50_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    timeoutSpy.mockRestore();
  });

  it("fails closed on a malformed probe budget without calling the origin", async () => {
    const fetchMock = mockOrigin();
    const app = createApiProxyRoutes();
    const response = await app.request(
      "http://store.test/api/platform/llm/credentials/cred-1/test",
      {
        method: "POST",
        headers: { "content-type": "application/json", Authorization: "Bearer admin-token" },
        body: "{}",
      },
      { ...env, LLM_PROBE_UPSTREAM_TIMEOUT_MS: "not-a-number" },
    );
    expect(response.status).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

/**
 * A3: the external workflow API through the edge.
 *
 * The workflow token is **not a JWT**, so the proxy must neither parse it as one nor strip it: the origin verifies it
 * against its own key and revocation row, and refuses a tenant the credential does not hold. The policy is
 * `public: true, optionalAuth: false` — the shape the MCP endpoint already uses for the same reason — and this test
 * pins the two properties that make the external call reachable at all.
 */
describe("workflow API proxy (A3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(parseToken).mockResolvedValue({ kind: "none" });
  });

  it("forwards a workflow token without parsing it, and signs the edge-resolved tenant", async () => {
    const fetchMock = mockOrigin();
    const app = createApiProxyRoutes();

    const response = await app.request(
      "http://acme.test/api/workflows/runs",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer nnwf_abc.def",
          "content-type": "application/json",
        },
        body: JSON.stringify({ name: "order-thanks" }),
      },
      env,
    );

    expect(response.status).toBe(200);
    // Not a JWT: the edge must not try to validate it as one.
    expect(parseToken).not.toHaveBeenCalled();
    const [target, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const headers = new Headers(init.headers);
    expect(target).toBe("http://origin.test/api/workflows/runs");
    // Forwarded verbatim: the origin is the only authority for this credential.
    expect(headers.get("Authorization")).toBe("Bearer nnwf_abc.def");
    // ...and the request still carries the edge-signed tenant the origin compares the token against.
    expect(headers.get("x-org-id")).toBe("org-1");
    expect(headers.get("x-auth-hmac")).toBeTruthy();
  });

  it("keeps the authoring routes behind the JWT gate", async () => {
    mockOrigin();
    const app = createApiProxyRoutes();
    vi.mocked(parseToken).mockResolvedValue({ kind: "invalid", reason: "missing" } as never);

    const response = await app.request(
      "http://acme.test/api/workflows/definitions",
      { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
      env,
    );

    expect(response.status).toBe(401);
  });
});
