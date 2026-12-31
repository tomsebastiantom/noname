import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { completeLoginWithTotp, loginWithCredentials } from "./client";

/**
 * Tenant-org login regression: ZITADEL's `POST /v2/sessions` resolves `checks.user.loginName` inside
 * the PAT's **default** org unless `x-zitadel-orgid` scopes the lookup. The PAT's default org is the
 * demo tenant, so every provisioned tenant's first admin got 404 `Errors.User.NotFound` on
 * `POST /api/auth/:orgId/login`. The session create now carries the login's org id; the remaining
 * PAT calls act on the session/auth-request ids the flow already scoped to that org.
 */
const ISSUER = "http://zitadel.test";
const TENANT_ORG = "405409404603596917";

type EnvKey = "ZITADEL_ISSUER" | "ZITADEL_LOGIN_CLIENT_PAT" | "ZITADEL_PROJECT_ID";
const saved = new Map<string, string | undefined>();

function setEnv(key: EnvKey, value: string | undefined) {
  if (!saved.has(key)) saved.set(key, process.env[key]);
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

function fakeJwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none", typ: "JWT" })}.${encode(payload)}.sig`;
}

type CapturedCall = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
};

function headersOf(init?: RequestInit): Record<string, string> {
  return Object.fromEntries(new Headers(init?.headers as HeadersInit).entries());
}

/**
 * A stub ZITADEL OIDC/PAT server. `requireOrgForUser` mimics the real failure: the session create
 * finds the user only when `x-zitadel-orgid` names the tenant org that owns the login name
 * (otherwise 404 `Errors.User.NotFound`, exactly the live probe).
 */
function loginServer(options: { tenantOrgId: string; requireOrgForUser?: boolean }) {
  const calls: CapturedCall[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const headers = headersOf(init);
    const body =
      typeof init?.body === "string"
        ? init.body
        : init?.body instanceof URLSearchParams
          ? init.body.toString()
          : "";
    calls.push({ url, method, headers, body });

    if (url.startsWith(`${ISSUER}/oauth/v2/authorize`)) {
      return new Response(null, {
        status: 302,
        headers: { location: `${ISSUER}/ui/login/login?authRequest=req-1` },
      });
    }
    if (url === `${ISSUER}/v2/sessions` && method === "POST") {
      if (options.requireOrgForUser && headers["x-zitadel-orgid"] !== options.tenantOrgId) {
        return Response.json({ message: "Errors.User.NotFound" }, { status: 404 });
      }
      return Response.json({ sessionId: "sess-1", sessionToken: "st-1" });
    }
    if (url === `${ISSUER}/v2/sessions/sess-1` && method === "PATCH") {
      return Response.json({ sessionId: "sess-1", sessionToken: "st-2" });
    }
    if (url === `${ISSUER}/v2/oidc/auth_requests/req-1` && method === "POST") {
      return Response.json({
        callbackUrl: `${ISSUER}/ui/login/callback?code=code-1&state=state-1`,
      });
    }
    if (url === `${ISSUER}/oauth/v2/token` && method === "POST") {
      return Response.json({
        access_token: "at-1",
        refresh_token: "rt-1",
        expires_in: 3600,
        id_token: fakeJwt({ name: "Walk Admin", email: "walk-admin2@example.com" }),
      });
    }
    return Response.json({ message: `unexpected ${method} ${url}` }, { status: 500 });
  });
  vi.stubGlobal("fetch", fetchMock);

  const callsTo = (suffix: string, method: string) =>
    calls.filter((call) => call.url.endsWith(suffix) && call.method === method);
  return { calls, fetchMock, callsTo };
}

const credentials = (orgId: string) => ({
  orgId,
  email: "walk-admin2@example.com",
  password: "dev-password",
  clientId: "client-1",
  redirectUri: "http://app.example.test/callback",
  codeVerifier: "verifier-1",
});

describe("loginWithCredentials tenant-org scoping", () => {
  beforeEach(() => {
    setEnv("ZITADEL_ISSUER", ISSUER);
    setEnv("ZITADEL_LOGIN_CLIENT_PAT", "login-pat");
    setEnv("ZITADEL_PROJECT_ID", undefined);
  });
  afterEach(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    saved.clear();
    vi.unstubAllGlobals();
  });

  it("scopes the session user lookup to the login's org and carries that org through the flow", async () => {
    const api = loginServer({ tenantOrgId: TENANT_ORG });

    const result = await loginWithCredentials(credentials(TENANT_ORG));

    expect(result).toMatchObject({
      status: "success",
      accessToken: "at-1",
      refreshToken: "rt-1",
      expiresIn: 3600,
      email: "walk-admin2@example.com",
      displayName: "Walk Admin",
    });
    // The one PAT call that searches a user by loginName is org-scoped.
    const sessionPost = api.callsTo("/v2/sessions", "POST");
    expect(sessionPost).toHaveLength(1);
    expect(sessionPost[0]?.headers).toMatchObject({
      authorization: "Bearer login-pat",
      "content-type": "application/json",
      "x-zitadel-orgid": TENANT_ORG,
    });
    expect(JSON.parse(sessionPost[0]?.body as string)).toEqual({
      checks: { user: { loginName: "walk-admin2@example.com" } },
    });
    // The auth request was already started with the same org scope.
    const authorizeUrl = new URL(
      api.calls.find((call) => call.url.includes("/oauth/v2/authorize"))!.url,
    );
    expect(authorizeUrl.searchParams.get("scope")).toContain(
      `urn:zitadel:iam:org:id:${TENANT_ORG}`,
    );
    // The encrypted-cookie session needs a refresh token: offline_access is requested.
    expect(authorizeUrl.searchParams.get("scope")).toContain("offline_access");
    // The rest of the flow is unchanged: password check, session finalize, code exchange.
    const passwordPatch = api.callsTo("/v2/sessions/sess-1", "PATCH")[0];
    expect(passwordPatch?.headers["x-zitadel-session-token"]).toBe("st-1");
    expect(JSON.parse(passwordPatch?.body as string)).toEqual({
      checks: { password: { password: "dev-password" } },
    });
    expect(JSON.parse(api.callsTo("/v2/oidc/auth_requests/req-1", "POST")[0]!.body)).toEqual({
      session: { sessionId: "sess-1", sessionToken: "st-2" },
    });
    expect(api.callsTo("/oauth/v2/token", "POST")[0]?.body).toContain("code=code-1");
  });

  it("lets a tenant-org user log in when ZITADEL only finds the login name with the org header", async () => {
    // The stub returns 404 Errors.User.NotFound unless x-zitadel-orgid names the tenant org — the
    // exact live behaviour that made every non-demo tenant's invited owner's login fail.
    const api = loginServer({ tenantOrgId: TENANT_ORG, requireOrgForUser: true });

    const result = await loginWithCredentials(credentials(TENANT_ORG));

    expect(result.status).toBe("success");
    expect(api.callsTo("/v2/sessions", "POST")[0]?.headers["x-zitadel-orgid"]).toBe(TENANT_ORG);
    expect(api.callsTo("/oauth/v2/token", "POST")).toHaveLength(1);
  });

  it("keeps the MFA completion path working for a tenant-org session (TOTP verify + finalize + token exchange)", async () => {
    const api = loginServer({ tenantOrgId: TENANT_ORG, requireOrgForUser: true });

    const completed = await completeLoginWithTotp({
      orgId: TENANT_ORG,
      sessionId: "sess-1",
      sessionToken: "st-2",
      authRequestId: "req-1",
      totpCode: "123456",
      clientId: "client-1",
      redirectUri: "http://app.example.test/callback",
      codeVerifier: "verifier-1",
    });

    expect(completed).toMatchObject({
      accessToken: "at-1",
      refreshToken: "rt-1",
      expiresIn: 3600,
      email: "walk-admin2@example.com",
      displayName: "Walk Admin",
    });
    const patches = api.callsTo("/v2/sessions/sess-1", "PATCH");
    expect(patches).toHaveLength(1);
    expect(JSON.parse(patches[0]!.body)).toEqual({ checks: { totp: { code: "123456" } } });
    expect(patches[0]?.headers["x-zitadel-session-token"]).toBe("st-2");
    expect(api.callsTo("/v2/oidc/auth_requests/req-1", "POST")).toHaveLength(1);
    expect(api.callsTo("/oauth/v2/token", "POST")).toHaveLength(1);
    // MFA completion acts on the org-scoped session/auth-request ids; it never searches a user.
    expect(api.callsTo("/v2/sessions", "POST")).toHaveLength(0);
  });

  it("keeps demo-org login unchanged (same flow, demo org on the session header)", async () => {
    const api = loginServer({ tenantOrgId: "demo-org" });

    const result = await loginWithCredentials(credentials("demo-org"));

    expect(result.status).toBe("success");
    expect(api.callsTo("/v2/sessions", "POST")[0]?.headers["x-zitadel-orgid"]).toBe("demo-org");
    expect(api.callsTo("/oauth/v2/token", "POST")).toHaveLength(1);
  });
});
