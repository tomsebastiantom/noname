import {
  decryptSessionCookie,
  parseSessionCookieKeys,
  readSessionCookieHeader,
  SESSION_COOKIE_NAME,
  SESSION_CSRF_COOKIE_NAME,
  sessionCookieMaxAgeSeconds,
} from "@noname/auth";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleDomainError } from "../../../../kernel/errors/error-handler";
import { registerAuthLoginRoutes } from "./login";
import { registerAuthOAuthRoutes } from "./oauth";

const ORG_ID = "org-1";
const HOST = "yogastore.test";
const KID = "k-login-test";
const KEY_B64 = Buffer.alloc(32, 9).toString("base64");

function fakeJwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none", typ: "JWT" })}.${encode(payload)}.sig`;
}

const ACCESS_TOKEN = fakeJwt({ sub: "user-1", exp: Math.floor(Date.now() / 1000) + 3600 });

function makeApp(
  overrides: Partial<Record<"login" | "verifyMfa" | "exchangeOAuthCallback", unknown>> = {},
) {
  const identity = {
    login: vi.fn(
      overrides.login ??
        (async () => ({
          accessToken: ACCESS_TOKEN,
          refreshToken: "refresh-token-1",
          expiresIn: 3600,
          email: "ada@example.com",
          displayName: "Ada Admin",
        })),
    ),
    verifyMfa: vi.fn(
      overrides.verifyMfa ??
        (async () => ({
          accessToken: ACCESS_TOKEN,
          refreshToken: "refresh-token-2",
          expiresIn: 3600,
          email: "ada@example.com",
          displayName: "Ada Admin",
        })),
    ),
    exchangeOAuthCallback: vi.fn(
      overrides.exchangeOAuthCallback ??
        (async () => ({
          accessToken: ACCESS_TOKEN,
          refreshToken: "refresh-token-3",
          expiresIn: 3600,
          email: "ada@example.com",
          displayName: "Ada Admin",
        })),
    ),
  };
  const routes = new Hono();
  routes.onError((err, c) => handleDomainError(err, c) ?? c.json({ error: "internal" }, 500));
  const deps = {
    identity,
    tenantSettings: {
      resolveStoreSlug: async (slug: string) => (slug === "yogastore" ? ORG_ID : null),
    },
    withOrgLock: async <T>(_orgId: string, work: (tx: unknown) => Promise<T>) => work({}),
  } as never;
  registerAuthLoginRoutes(routes, deps);
  registerAuthOAuthRoutes(routes, deps);
  return { routes, identity };
}

function loginRequest(path: string, body: unknown) {
  return new Request(`http://${HOST}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-host": HOST,
      "x-forwarded-proto": "https",
    },
    body: JSON.stringify(body),
  });
}

function loginBody() {
  return {
    email: "ada@example.com",
    password: "correct horse battery staple",
    codeVerifier: "v".repeat(43),
    clientId: "client-1",
    redirectUri: "http://localhost:5173/auth/callback",
  };
}

function setCookiesOf(response: Response): string[] {
  return typeof response.headers.getSetCookie === "function"
    ? response.headers.getSetCookie()
    : [response.headers.get("set-cookie") ?? ""].filter(Boolean);
}

function cookiePair(setCookie: string): string {
  return setCookie.split(";")[0] ?? "";
}

async function decryptFromCookieHeader(setCookies: string[]) {
  const sessionHeader = setCookies.find((value) => value.startsWith(`${SESSION_COOKIE_NAME}=`));
  expect(sessionHeader).toBeDefined();
  expect(sessionHeader).toContain("HttpOnly");
  expect(sessionHeader).toContain("Secure");
  expect(sessionHeader).toContain("SameSite=Lax");
  expect(sessionHeader).toContain("Path=/");
  expect(sessionHeader).not.toMatch(/Domain=/i);
  const header = cookiePair(sessionHeader ?? "");
  const read = readSessionCookieHeader(header);
  expect(read.kind).toBe("ok");
  const keyring = parseSessionCookieKeys(
    JSON.stringify({
      current: { kid: KID, key: KEY_B64 },
      previous: { kid: "k-previous", key: Buffer.alloc(32, 3).toString("base64") },
    }),
  );
  return decryptSessionCookie(read.kind === "ok" ? (read.value ?? "") : "", keyring, {
    host: HOST,
  });
}

describe("auth origin completed-login session cookie", () => {
  let savedKeys: string | undefined;
  let savedIdle: string | undefined;
  let savedAbsolute: string | undefined;

  beforeEach(() => {
    savedKeys = process.env.SESSION_COOKIE_KEYS;
    savedIdle = process.env.SESSION_IDLE_SECONDS;
    savedAbsolute = process.env.SESSION_ABSOLUTE_SECONDS;
    process.env.SESSION_COOKIE_KEYS = JSON.stringify({
      current: { kid: KID, key: KEY_B64 },
      previous: { kid: "k-previous", key: Buffer.alloc(32, 3).toString("base64") },
    });
  });

  afterEach(() => {
    if (savedKeys === undefined) delete process.env.SESSION_COOKIE_KEYS;
    else process.env.SESSION_COOKIE_KEYS = savedKeys;
    if (savedIdle === undefined) delete process.env.SESSION_IDLE_SECONDS;
    else process.env.SESSION_IDLE_SECONDS = savedIdle;
    if (savedAbsolute === undefined) delete process.env.SESSION_ABSOLUTE_SECONDS;
    else process.env.SESSION_ABSOLUTE_SECONDS = savedAbsolute;
  });

  it("password login sets the encrypted __Host cookie and returns identity only", async () => {
    const { routes } = makeApp();
    const response = await routes.request(loginRequest("/yogastore/login", loginBody()));
    const body = (await response.json()) as { data: Record<string, unknown> };

    expect(response.status).toBe(200);
    expect(body.data).toMatchObject({ email: "ada@example.com", displayName: "Ada Admin" });
    expect(body.data).not.toHaveProperty("accessToken");
    expect(body.data).not.toHaveProperty("refreshToken");
    expect(body.data).not.toHaveProperty("expiresIn");
    expect(JSON.stringify(body)).not.toContain("refresh-token-1");
    expect(JSON.stringify(body)).not.toContain(ACCESS_TOKEN);

    const setCookies = setCookiesOf(response);
    expect(setCookies.some((value) => value.startsWith(`${SESSION_CSRF_COOKIE_NAME}=`))).toBe(true);
    const decoded = await decryptFromCookieHeader(setCookies);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      expect(decoded.payload.uid).toBe("user-1");
      expect(decoded.payload.orgId).toBe(ORG_ID);
      expect(decoded.payload.accessToken).toBe(ACCESS_TOKEN);
      expect(decoded.payload.refreshToken).toBe("refresh-token-1");
      expect(decoded.payload.csrf).toBeTruthy();
      expect(decoded.payload.absoluteExpiresAt).toBeGreaterThan(decoded.payload.lastSeenAt);
      expect(sessionCookieMaxAgeSeconds(decoded.payload, decoded.payload.lastSeenAt)).toBe(43_200);
    }
  });

  it("MFA verification sets the cookie with the rotated refresh token and returns identity only", async () => {
    const { routes } = makeApp();
    const response = await routes.request(
      loginRequest("/yogastore/mfa/verify", {
        sessionId: "sess-1",
        sessionToken: "st-1",
        authRequestId: "req-1",
        totpCode: "123456",
        codeVerifier: "v".repeat(43),
        clientId: "client-1",
        redirectUri: "http://localhost:5173/auth/callback",
      }),
    );
    const body = (await response.json()) as { data: Record<string, unknown> };
    expect(response.status).toBe(200);
    expect(body.data).toMatchObject({ email: "ada@example.com", displayName: "Ada Admin" });
    expect(body.data).not.toHaveProperty("accessToken");
    const decoded = await decryptFromCookieHeader(setCookiesOf(response));
    expect(decoded.ok).toBe(true);
    if (decoded.ok) expect(decoded.payload.refreshToken).toBe("refresh-token-2");
  });

  it("OAuth callback sets the cookie and returns identity only", async () => {
    const { routes } = makeApp();
    const response = await routes.request(
      loginRequest("/yogastore/callback", {
        code: "code-1",
        codeVerifier: "v".repeat(43),
        clientId: "client-1",
        redirectUri: "http://localhost:5173/auth/callback",
      }),
    );
    const body = (await response.json()) as { data: Record<string, unknown> };
    expect(response.status).toBe(200);
    expect(body.data).not.toHaveProperty("accessToken");
    expect(body.data).not.toHaveProperty("refreshToken");
    const decoded = await decryptFromCookieHeader(setCookiesOf(response));
    expect(decoded.ok).toBe(true);
    if (decoded.ok) expect(decoded.payload.refreshToken).toBe("refresh-token-3");
  });

  it("keeps MFA challenge state short-lived and does not set a session cookie on the challenge step", async () => {
    const { routes } = makeApp({
      login: async () => ({
        mfaRequired: true,
        sessionId: "sess-1",
        sessionToken: "st-1",
        authRequestId: "req-1",
      }),
    });
    const response = await routes.request(loginRequest("/yogastore/login", loginBody()));
    const body = (await response.json()) as { data: Record<string, unknown> };
    expect(response.status).toBe(200);
    expect(body.data).toEqual({
      mfaRequired: true,
      sessionId: "sess-1",
      sessionToken: "st-1",
      authRequestId: "req-1",
    });
    expect(setCookiesOf(response)).toEqual([]);
  });

  it("fails closed instead of completing a login without a refresh token", async () => {
    const { routes } = makeApp({
      login: async () => ({
        accessToken: ACCESS_TOKEN,
        refreshToken: "",
        expiresIn: 3600,
        email: "ada@example.com",
        displayName: "Ada Admin",
      }),
    });
    const response = await routes.request(loginRequest("/yogastore/login", loginBody()));
    expect(response.status).toBe(503);
    expect(setCookiesOf(response)).toEqual([]);
  });

  it("fails closed with 503 when SESSION_IDLE_SECONDS or SESSION_ABSOLUTE_SECONDS is invalid", async () => {
    for (const [name, value] of [
      ["SESSION_IDLE_SECONDS", "12x"],
      ["SESSION_ABSOLUTE_SECONDS", "0"],
    ] as const) {
      const previous = process.env[name];
      process.env[name] = value;
      try {
        const { routes } = makeApp();
        const response = await routes.request(loginRequest("/yogastore/login", loginBody()));
        expect(response.status).toBe(503);
        expect(setCookiesOf(response)).toEqual([]);
      } finally {
        if (previous === undefined) delete process.env[name];
        else process.env[name] = previous;
      }
    }
  });
});
