import {
  encodeSessionCookieChunks,
  encryptSessionCookieData,
  parseSessionCookieKeys,
  SESSION_CSRF_COOKIE_NAME,
  sessionAccessExpiresAt,
  sessionDeadlines,
  type SessionKeyring,
  type SessionCookieData,
} from "@noname/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseAccessToken, parseToken } from "../auth";
import type { Env } from "../types";
import { createApiProxyRoutes } from "./proxy";

vi.mock("../auth", () => ({
  parseToken: vi.fn(),
  parseAccessToken: vi.fn(),
  unauthenticatedResponse: vi.fn(() => Response.json({ error: "Unauthorized" }, { status: 401 })),
  validateJwt: vi.fn(),
}));
vi.mock("./resolve-proxy-org", () => ({
  resolveProxyOrg: vi.fn(async () => ({ kind: "resolved", orgId: "org-1" })),
}));

const HOST = "store.test";
const ORIGIN = `http://${HOST}`;
const ISSUER = "https://issuer.test";
const KID = "k-2026-12-31";
function keyBase64(seed: number): string {
  let binary = "";
  for (const byte of new Uint8Array(32).fill(seed)) binary += String.fromCharCode(byte);
  return btoa(binary);
}
const KEY_B64 = keyBase64(7);
const KEYRING: SessionKeyring = parseSessionCookieKeys(
  JSON.stringify({ current: { kid: KID, key: KEY_B64 } }),
);

const env = {
  API_ORIGIN: "http://origin.test",
  WORKER_SERVER_SECRET: "worker-secret",
  ZITADEL_ISSUER: ISSUER,
  ZITADEL_CLIENT_ID: "public-client-id",
  SESSION_COOKIE_KEYS: JSON.stringify({ current: { kid: KID, key: KEY_B64 } }),
} as unknown as Env;

function payload(now: number, overrides: Partial<SessionCookieData> = {}): SessionCookieData {
  const deadlines = sessionDeadlines({ now, idleSeconds: 43_200, absoluteSeconds: 604_800 });
  return {
    v: 1,
    kid: KID,
    uid: "user-1",
    orgId: "org-1",
    accessToken: "access-token-1",
    accessExpiresAt: sessionAccessExpiresAt(now, 43_200),
    refreshToken: "refresh-token-1",
    refreshExpiresAt: deadlines.refreshExpiresAt,
    absoluteExpiresAt: deadlines.absoluteExpiresAt,
    idleExpiresAt: deadlines.idleExpiresAt,
    lastSeenAt: now,
    csrf: "csrf-token-1",
    ...overrides,
  };
}

async function cookieHeaderFor(p: SessionCookieData, host = HOST): Promise<string> {
  const ciphertext = await encryptSessionCookieData(p, KEYRING, { host });
  const chunks = encodeSessionCookieChunks(ciphertext).map(
    (chunk) => `${chunk.name}=${chunk.value}`,
  );
  return [`${SESSION_CSRF_COOKIE_NAME}=${p.csrf}`, ...chunks].join("; ");
}

function edgeContext() {
  return {
    orgId: "org-1",
    userId: "user-1",
    roleGrants: [{ roleKey: "admin", grantOrgIds: ["org-1"] }],
  };
}

function originFetchMock(
  handler?: (url: string, init?: RequestInit) => Response | Promise<Response>,
) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith(`${ISSUER}/oauth/v2/token`)) {
      return Response.json({
        access_token: "access-token-2",
        refresh_token: "refresh-token-2",
        expires_in: 3600,
      });
    }
    if (url.startsWith(`${ISSUER}/oauth/v2/revoke`)) {
      return new Response("{}", { status: 200 });
    }
    return handler ? handler(url, init) : Response.json({ data: { ok: true } });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function callTo(fetchMock: ReturnType<typeof vi.fn>, needle: string) {
  return fetchMock.mock.calls.find((call) => String(call[0]).includes(needle));
}

function forwardedHeaders(fetchMock: ReturnType<typeof vi.fn>) {
  const originCall = fetchMock.mock.calls.find((call) =>
    String(call[0]).startsWith("http://origin.test"),
  );
  if (!originCall) throw new Error("origin was not called");
  return new Headers(originCall[1]?.headers);
}

function setCookiesOf(response: Response): string[] {
  return typeof response.headers.getSetCookie === "function"
    ? response.headers.getSetCookie()
    : [response.headers.get("set-cookie") ?? ""].filter(Boolean);
}

function cookieHeaderFromSetCookies(cookies: string[]): string {
  return cookies
    .map((value) => value.split(";")[0]?.trim())
    .filter((value): value is string => Boolean(value))
    .join("; ");
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(parseAccessToken).mockResolvedValue({ kind: "ok", context: edgeContext() });
  vi.mocked(parseToken).mockResolvedValue({ kind: "none" });
});

describe("encrypted session cookie at the edge", () => {
  it("decrypts the cookie, injects a Bearer for the origin and never forwards the session cookie itself", async () => {
    const now = Date.now();
    const fetchMock = originFetchMock();
    const app = createApiProxyRoutes();
    const response = await app.request(
      `${ORIGIN}/api/documents/page`,
      { headers: { Cookie: await cookieHeaderFor(payload(now)), Host: HOST } },
      env,
    );

    expect(response.status).toBe(200);
    const headers = forwardedHeaders(fetchMock);
    expect(headers.get("Authorization")).toBe("Bearer access-token-1");
    expect(headers.get("x-user-id")).toBe("user-1");
    expect(headers.get("x-session-expires-at")).toBeTruthy();
    expect(headers.get("Cookie")).toBeNull();
    expect(parseAccessToken).toHaveBeenCalledWith("access-token-1", env);
  });

  it("rejects a cookie copied to another host", async () => {
    const now = Date.now();
    const fetchMock = originFetchMock();
    const app = createApiProxyRoutes();
    const response = await app.request(
      `${ORIGIN}/api/documents/page`,
      { headers: { Cookie: await cookieHeaderFor(payload(now), "other.test"), Host: HOST } },
      env,
    );

    expect(response.status).toBe(401);
    expect(callTo(fetchMock, "origin.test")).toBeUndefined();
  });

  it("never accepts a raw access_token cookie or query parameter as authentication", async () => {
    const fetchMock = originFetchMock();
    const app = createApiProxyRoutes();
    const response = await app.request(
      `${ORIGIN}/api/documents/page?access_token=raw-query-token`,
      {
        headers: {
          Cookie: "access_token=raw-cookie-token",
          Host: HOST,
        },
      },
      env,
    );
    expect(response.status).toBe(401);
    expect(callTo(fetchMock, "origin.test")).toBeUndefined();
  });

  it("does not inject a Bearer on the notifications stream (ticket-only) even with a session cookie", async () => {
    const now = Date.now();
    const fetchMock = originFetchMock();
    const app = createApiProxyRoutes();
    const response = await app.request(
      `${ORIGIN}/api/notifications/stream?stream_ticket=ticket-1`,
      { headers: { Cookie: await cookieHeaderFor(payload(now)), Host: HOST } },
      env,
    );

    expect(response.status).toBe(200);
    const headers = forwardedHeaders(fetchMock);
    expect(headers.has("Authorization")).toBe(false);
    expect(headers.has("Cookie")).toBe(false);
    expect(parseAccessToken).not.toHaveBeenCalled();
  });

  it("forwards a valid session cookie's notifications stream request without any Authorization (no ticket)", async () => {
    const now = Date.now();
    const fetchMock = originFetchMock(() =>
      Response.json({ error: "Authentication required" }, { status: 401 }),
    );
    const app = createApiProxyRoutes();
    const response = await app.request(
      `${ORIGIN}/api/notifications/stream`,
      { headers: { Cookie: await cookieHeaderFor(payload(now)), Host: HOST } },
      env,
    );

    expect(response.status).toBe(401);
    const headers = forwardedHeaders(fetchMock);
    expect(headers.has("Authorization")).toBe(false);
    expect(headers.has("Cookie")).toBe(false);
  });

  it("forwards a valid session cookie's collab WebSocket upgrade without cookie-derived Authorization", async () => {
    const now = Date.now();
    const fetchMock = originFetchMock(() =>
      Response.json({ error: "invalid ticket" }, { status: 401 }),
    );
    const app = createApiProxyRoutes();
    const response = await app.request(
      `${ORIGIN}/api/collab/layout/ws`,
      {
        headers: {
          Cookie: await cookieHeaderFor(payload(now)),
          Host: HOST,
          Origin: ORIGIN,
          Upgrade: "websocket",
          Connection: "Upgrade",
          "sec-websocket-key": "abc",
          "sec-websocket-version": "13",
        },
      },
      env,
    );
    expect(response.status).toBe(401);
    expect(callTo(fetchMock, "collab/layout/ws")).toBeDefined();
    expect(forwardedHeaders(fetchMock).has("Authorization")).toBe(false);
  });

  it("requires exact Origin and the CSRF header on unsafe cookie-authenticated requests", async () => {
    const now = Date.now();
    const cookie = await cookieHeaderFor(payload(now));
    const app = createApiProxyRoutes();
    const fetchMock = originFetchMock();

    const noOrigin = await app.request(
      `${ORIGIN}/api/documents/page`,
      { method: "POST", headers: { Cookie: cookie, Host: HOST }, body: "{}" },
      env,
    );
    expect(noOrigin.status).toBe(403);

    const wrongOrigin = await app.request(
      `${ORIGIN}/api/documents/page`,
      {
        method: "POST",
        headers: {
          Cookie: cookie,
          Host: HOST,
          Origin: "https://evil.test",
          "x-csrf-token": "csrf-token-1",
        },
        body: "{}",
      },
      env,
    );
    expect(wrongOrigin.status).toBe(403);

    const noCsrf = await app.request(
      `${ORIGIN}/api/documents/page`,
      {
        method: "POST",
        headers: { Cookie: cookie, Host: HOST, Origin: ORIGIN },
        body: "{}",
      },
      env,
    );
    expect(noCsrf.status).toBe(403);
    expect(callTo(fetchMock, "origin.test")).toBeUndefined();

    const accepted = await app.request(
      `${ORIGIN}/api/documents/page`,
      {
        method: "POST",
        headers: {
          Cookie: cookie,
          Host: HOST,
          Origin: ORIGIN,
          "x-csrf-token": "csrf-token-1",
        },
        body: "{}",
      },
      env,
    );
    expect(accepted.status).toBe(200);
    expect(callTo(fetchMock, "origin.test")).toBeDefined();
  });

  it("requires an exact Origin on WebSocket upgrades", async () => {
    const fetchMock = originFetchMock(() => new Response("upgrade", { status: 200 }));
    const app = createApiProxyRoutes();
    const base = {
      Upgrade: "websocket",
      Connection: "Upgrade",
      Host: HOST,
      "sec-websocket-key": "abc",
      "sec-websocket-version": "13",
    };
    const missing = await app.request(
      `${ORIGIN}/api/collab/layout/ws?collab_ticket=ticket-1`,
      { headers: base },
      env,
    );
    expect(missing.status).toBe(403);

    const wrong = await app.request(
      `${ORIGIN}/api/collab/layout/ws?collab_ticket=ticket-1`,
      { headers: { ...base, Origin: "https://evil.test" } },
      env,
    );
    expect(wrong.status).toBe(403);

    const ok = await app.request(
      `${ORIGIN}/api/collab/layout/ws?collab_ticket=ticket-1`,
      { headers: { ...base, Origin: ORIGIN } },
      env,
    );
    expect(ok.status).toBe(200);
    expect(callTo(fetchMock, "collab/layout/ws")).toBeDefined();
  });

  it("passes the auth origin's session Set-Cookie values through unchanged", async () => {
    originFetchMock(() => {
      const response = Response.json({ data: { email: "ada@example.com" } });
      response.headers.append(
        "Set-Cookie",
        "__Host-nn_session=0.1.abcdef; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=43200",
      );
      response.headers.append(
        "Set-Cookie",
        "__Host-nn_csrf=csrf-1; Path=/; Secure; SameSite=Lax; Max-Age=43200",
      );
      return response;
    });
    const app = createApiProxyRoutes();
    const response = await app.request(
      `${ORIGIN}/api/auth/org-1/login`,
      {
        method: "POST",
        headers: { Host: HOST, Origin: ORIGIN, "content-type": "application/json" },
        body: "{}",
      },
      env,
    );
    expect(response.status).toBe(200);
    const cookies = setCookiesOf(response);
    expect(cookies).toHaveLength(2);
    expect(cookies[0]).toContain("__Host-nn_session=");
    expect(cookies[1]).toContain("__Host-nn_csrf=");
  });
});

describe("single refresh authority: normal requests never call ZITADEL", () => {
  it("two concurrent near-expiry normal requests return session_refresh_required, call no token endpoint and clear no cookie", async () => {
    const now = Date.now();
    const cookie = await cookieHeaderFor(payload(now, { accessExpiresAt: now + 10_000 }));
    const fetchMock = originFetchMock();
    const app = createApiProxyRoutes();
    const [first, second] = await Promise.all([
      app.request(`${ORIGIN}/api/documents/a`, { headers: { Cookie: cookie, Host: HOST } }, env),
      app.request(`${ORIGIN}/api/documents/b`, { headers: { Cookie: cookie, Host: HOST } }, env),
    ]);

    for (const response of [first, second]) {
      expect(response.status).toBe(401);
      expect(setCookiesOf(response)).toEqual([]);
      const body = (await response.json()) as { code?: string };
      expect(body.code).toBe("session_refresh_required");
    }
    expect(callTo(fetchMock, `${ISSUER}/oauth/v2/token`)).toBeUndefined();
    expect(callTo(fetchMock, "origin.test")).toBeUndefined();
  });

  it("slides the idle deadline (touch) without calling ZITADEL", async () => {
    const now = Date.now();
    const p = payload(now, {
      lastSeenAt: now - 301_000,
      idleExpiresAt: now + 43_200_000 - 301_000,
    });
    const fetchMock = originFetchMock();
    const app = createApiProxyRoutes();
    const response = await app.request(
      `${ORIGIN}/api/documents/page`,
      { headers: { Cookie: await cookieHeaderFor(p), Host: HOST } },
      env,
    );

    expect(response.status).toBe(200);
    expect(callTo(fetchMock, `${ISSUER}/oauth/v2/token`)).toBeUndefined();
    expect(setCookiesOf(response).some((value) => value.startsWith("__Host-nn_session="))).toBe(
      true,
    );
  });

  it("fails closed with 503 when SESSION_REFRESH_LEEWAY_SECONDS or SESSION_TOUCH_INTERVAL_SECONDS is invalid", async () => {
    const now = Date.now();
    const cookie = await cookieHeaderFor(payload(now));
    const fetchMock = originFetchMock();
    const app = createApiProxyRoutes();
    for (const badEnv of [
      { ...env, SESSION_REFRESH_LEEWAY_SECONDS: "abc" },
      { ...env, SESSION_TOUCH_INTERVAL_SECONDS: "0" },
    ]) {
      const response = await app.request(
        `${ORIGIN}/api/documents/page`,
        { headers: { Cookie: cookie, Host: HOST } },
        badEnv as Env,
      );
      expect(response.status).toBe(503);
      expect(((await response.json()) as { code?: string }).code).toBe("session_config");
    }
    expect(callTo(fetchMock, `${ISSUER}/oauth/v2/token`)).toBeUndefined();
  });

  it("returns session_refresh_required for near-expiry optional-auth capability lanes (checkout)", async () => {
    const now = Date.now();
    const cookie = await cookieHeaderFor(payload(now, { accessExpiresAt: now + 10_000 }));
    const fetchMock = originFetchMock();
    const app = createApiProxyRoutes();
    const response = await app.request(
      `${ORIGIN}/api/capabilities/commerce.checkout`,
      {
        method: "POST",
        headers: {
          Cookie: cookie,
          Host: HOST,
          Origin: ORIGIN,
          "x-csrf-token": "csrf-token-1",
        },
        body: JSON.stringify({ input: {} }),
      },
      env,
    );
    expect(response.status).toBe(401);
    expect(((await response.json()) as { code?: string }).code).toBe("session_refresh_required");
    expect(setCookiesOf(response)).toEqual([]);
    expect(callTo(fetchMock, `${ISSUER}/oauth/v2/token`)).toBeUndefined();
    expect(callTo(fetchMock, "origin.test")).toBeUndefined();
  });

  it("returns session_refresh_required for a public capability lane instead of silently dropping the Bearer", async () => {
    const now = Date.now();
    const cookie = await cookieHeaderFor(payload(now, { accessExpiresAt: now + 10_000 }));
    const fetchMock = originFetchMock();
    const app = createApiProxyRoutes();
    const response = await app.request(
      `${ORIGIN}/api/capabilities/commerce.orders.search`,
      {
        method: "POST",
        headers: {
          Cookie: cookie,
          Host: HOST,
          Origin: ORIGIN,
          "x-csrf-token": "csrf-token-1",
        },
        body: JSON.stringify({ input: {} }),
      },
      env,
    );
    expect(response.status).toBe(401);
    expect(((await response.json()) as { code?: string }).code).toBe("session_refresh_required");
    expect(setCookiesOf(response)).toEqual([]);
    expect(callTo(fetchMock, `${ISSUER}/oauth/v2/token`)).toBeUndefined();
    expect(callTo(fetchMock, "origin.test")).toBeUndefined();
  });

  it("keeps anonymous optional-auth behavior for routes explicitly marked anonymousOnInvalidCredential", async () => {
    const now = Date.now();
    const cookie = await cookieHeaderFor(payload(now, { accessExpiresAt: now + 10_000 }));
    const fetchMock = originFetchMock();
    const app = createApiProxyRoutes();
    const response = await app.request(
      `${ORIGIN}/api/analytics/track`,
      {
        method: "POST",
        headers: {
          Cookie: cookie,
          Host: HOST,
          Origin: ORIGIN,
          "x-csrf-token": "csrf-token-1",
          "content-type": "application/json",
        },
        body: JSON.stringify({ events: [] }),
      },
      env,
    );
    expect(response.status).toBe(200);
    expect(callTo(fetchMock, `${ISSUER}/oauth/v2/token`)).toBeUndefined();
    expect(forwardedHeaders(fetchMock).has("Authorization")).toBe(false);
  });
});

describe("dedicated session refresh endpoint", () => {
  it("rotates once at ZITADEL and sets the cookie; a second call with the rotated non-near cookie does not call ZITADEL", async () => {
    const now = Date.now();
    const p = payload(now, { accessExpiresAt: now + 10_000 });
    const cookie = await cookieHeaderFor(p);
    const app = createApiProxyRoutes();
    const fetchMock = originFetchMock();
    const tokenCalls = () =>
      fetchMock.mock.calls.filter((call) => String(call[0]).startsWith(`${ISSUER}/oauth/v2/token`));

    const ok = await app.request(
      `${ORIGIN}/api/auth/session/refresh`,
      {
        method: "POST",
        headers: { Cookie: cookie, Host: HOST, Origin: ORIGIN, "x-csrf-token": "csrf-token-1" },
        body: "{}",
      },
      env,
    );
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { data?: { refreshed?: boolean } };
    expect(body.data?.refreshed).toBe(true);
    const rotatedCookies = setCookiesOf(ok);
    expect(rotatedCookies.some((value) => value.startsWith("__Host-nn_session="))).toBe(true);
    expect(tokenCalls()).toHaveLength(1);
    const tokenBody = String(tokenCalls()[0]?.[1]?.body);
    expect(tokenBody).toContain("grant_type=refresh_token");
    expect(tokenBody).toContain("refresh_token=refresh-token-1");
    expect(tokenBody).toContain("client_id=public-client-id");

    const second = await app.request(
      `${ORIGIN}/api/auth/session/refresh`,
      {
        method: "POST",
        headers: {
          Cookie: cookieHeaderFromSetCookies(rotatedCookies),
          Host: HOST,
          Origin: ORIGIN,
          "x-csrf-token": "csrf-token-1",
        },
        body: "{}",
      },
      env,
    );
    expect(second.status).toBe(200);
    expect(((await second.json()) as { data?: { refreshed?: boolean } }).data?.refreshed).toBe(
      false,
    );
    expect(tokenCalls()).toHaveLength(1);
    expect(setCookiesOf(second)).toEqual([]);
    expect(callTo(fetchMock, "origin.test")).toBeUndefined();
  });

  it("keeps the rotated Set-Cookie when the refreshed access token fails verification", async () => {
    const now = Date.now();
    const cookie = await cookieHeaderFor(payload(now, { accessExpiresAt: now + 10_000 }));
    const app = createApiProxyRoutes();
    const fetchMock = originFetchMock();
    vi.mocked(parseAccessToken).mockResolvedValueOnce({
      kind: "invalid",
      reason: "invalid_token",
      detail: "bad signature",
    });

    const response = await app.request(
      `${ORIGIN}/api/auth/session/refresh`,
      {
        method: "POST",
        headers: { Cookie: cookie, Host: HOST, Origin: ORIGIN, "x-csrf-token": "csrf-token-1" },
        body: "{}",
      },
      env,
    );
    expect(((await response.json()) as { code?: string }).code).toBe("session_refresh_failed");
    const cookies = setCookiesOf(response);
    expect(cookies.some((value) => value.startsWith("__Host-nn_session="))).toBe(true);
    expect(callTo(fetchMock, `${ISSUER}/oauth/v2/token`)).toBeDefined();
  });

  it("leaves the cookie alone on invalid refresh token and transient ZITADEL failure", async () => {
    const now = Date.now();
    const cookie = await cookieHeaderFor(payload(now, { accessExpiresAt: now + 10_000 }));
    const app = createApiProxyRoutes();
    const fetchMock = originFetchMock();

    vi.mocked(fetchMock).mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input).startsWith(`${ISSUER}/oauth/v2/token`)) {
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      }
      return Response.json({ data: {} });
    });
    const invalid = await app.request(
      `${ORIGIN}/api/auth/session/refresh`,
      {
        method: "POST",
        headers: { Cookie: cookie, Host: HOST, Origin: ORIGIN, "x-csrf-token": "csrf-token-1" },
        body: "{}",
      },
      env,
    );
    expect(invalid.status).toBe(401);
    expect(setCookiesOf(invalid)).toEqual([]);
    expect(((await invalid.json()) as { code?: string }).code).toBe("session_refresh_failed");

    vi.mocked(fetchMock).mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input).startsWith(`${ISSUER}/oauth/v2/token`)) throw new Error("network down");
      return Response.json({ data: {} });
    });
    const transient = await app.request(
      `${ORIGIN}/api/auth/session/refresh`,
      {
        method: "POST",
        headers: { Cookie: cookie, Host: HOST, Origin: ORIGIN, "x-csrf-token": "csrf-token-1" },
        body: "{}",
      },
      env,
    );
    expect(transient.status).toBe(503);
    expect(setCookiesOf(transient)).toEqual([]);
  });

  it("rejects a missing CSRF header and fails closed on invalid timing env", async () => {
    const now = Date.now();
    const cookie = await cookieHeaderFor(payload(now, { accessExpiresAt: now + 10_000 }));
    const fetchMock = originFetchMock();
    const app = createApiProxyRoutes();

    const missingCsrf = await app.request(
      `${ORIGIN}/api/auth/session/refresh`,
      { method: "POST", headers: { Cookie: cookie, Host: HOST, Origin: ORIGIN }, body: "{}" },
      env,
    );
    expect(missingCsrf.status).toBe(403);

    const badEnv = { ...env, SESSION_TOUCH_INTERVAL_SECONDS: "12x" } as Env;
    const bad = await app.request(
      `${ORIGIN}/api/auth/session/refresh`,
      {
        method: "POST",
        headers: { Cookie: cookie, Host: HOST, Origin: ORIGIN, "x-csrf-token": "csrf-token-1" },
        body: "{}",
      },
      badEnv,
    );
    expect(bad.status).toBe(503);
    expect(((await bad.json()) as { code?: string }).code).toBe("session_config");
    expect(callTo(fetchMock, `${ISSUER}/oauth/v2/token`)).toBeUndefined();
  });
});

describe("logout", () => {
  it("is org-independent: on localhost with no tenant slug it revokes and clears the session and CSRF cookies", async () => {
    const now = Date.now();
    const cookie = await cookieHeaderFor(payload(now), "localhost");
    const fetchMock = originFetchMock();
    const app = createApiProxyRoutes();
    const response = await app.request(
      "http://localhost/api/auth/logout",
      {
        method: "POST",
        headers: {
          Cookie: cookie,
          Host: "localhost",
          Origin: "http://localhost",
          "x-csrf-token": "csrf-token-1",
        },
        body: "{}",
      },
      env,
    );

    expect(response.status).toBe(200);
    const revokeCall = callTo(fetchMock, `${ISSUER}/oauth/v2/revoke`);
    expect(revokeCall).toBeDefined();
    expect(String(revokeCall?.[1]?.body)).toContain("token=refresh-token-1");
    expect(callTo(fetchMock, "origin.test")).toBeUndefined();
    const cookies = setCookiesOf(response);
    expect(
      cookies.some(
        (value) => value.startsWith("__Host-nn_session=;") && value.includes("Max-Age=0"),
      ),
    ).toBe(true);
    expect(
      cookies.some(
        (value) => value.startsWith(`${SESSION_CSRF_COOKIE_NAME}=;`) && value.includes("Max-Age=0"),
      ),
    ).toBe(true);
  });

  it("refuses a logout without exact Origin or CSRF and does not revoke", async () => {
    const now = Date.now();
    const cookie = await cookieHeaderFor(payload(now));
    const fetchMock = originFetchMock();
    const app = createApiProxyRoutes();

    const noOrigin = await app.request(
      `${ORIGIN}/api/auth/logout`,
      { method: "POST", headers: { Cookie: cookie, Host: HOST }, body: "{}" },
      env,
    );
    expect(noOrigin.status).toBe(403);

    const noCsrf = await app.request(
      `${ORIGIN}/api/auth/logout`,
      { method: "POST", headers: { Cookie: cookie, Host: HOST, Origin: ORIGIN }, body: "{}" },
      env,
    );
    expect(noCsrf.status).toBe(403);
    expect(callTo(fetchMock, `${ISSUER}/oauth/v2/revoke`)).toBeUndefined();
  });
});
