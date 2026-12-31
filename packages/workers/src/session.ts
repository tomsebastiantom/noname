/**
 * Edge BFF session token handler (the sole decrypt/refresh/reissue owner).
 *
 * The browser holds one encrypted `__Host-nn_session` cookie. This module authenticates it with the shared
 * runtime-neutral codec, verifies the decrypted ZITADEL access token for identity/roles, refreshes it server-side
 * when it is near expiry, and re-encrypts the rotated payload on the response. Failed refreshes never clear the
 * cookie: an invalid refresh token answers 401 (the client decides when to log out) and a transient ZITADEL
 * failure answers 503. Nothing here logs a key, cookie value, token or decrypted payload.
 */

import {
  buildSessionClearCookieHeaders,
  buildSessionSetCookieHeaders,
  decryptSessionCookie,
  DEFAULT_SESSION_REFRESH_LEEWAY_SECONDS,
  DEFAULT_SESSION_TOUCH_INTERVAL_SECONDS,
  encryptSessionCookieData,
  normalizeSessionHost,
  parseSessionCookieKeys,
  readSessionCookieHeader,
  sessionAccessExpiresAt,
  sessionCookieMaxAgeSeconds,
  sessionNeedsRefresh,
  sessionNeedsTouch,
  touchSession,
  type SessionKeyring,
  type SessionCookieData,
} from "@noname/auth";
import { fetchWithTimeout, HTTP_BUDGETS } from "@noname/http";
import { parseAccessToken } from "./auth";
import { csrfHeaderMatches, originRefusalReason, requestPublicHost } from "./origin-guard";
import type { EdgeContext, Env } from "./types";

export type EdgeSessionOutcome =
  | { kind: "none" }
  | { kind: "invalid"; reason: string; detail?: string }
  | { kind: "transient"; detail: string }
  | {
      kind: "ok";
      payload: SessionCookieData;
      context: EdgeContext;
      accessToken: string;
      setCookies: string[];
      refreshed: boolean;
    };

const keyringCache = new Map<string, SessionKeyring>();

function keyringFor(env: Env): SessionKeyring {
  const raw = env.SESSION_COOKIE_KEYS?.trim();
  if (!raw) throw new Error("SESSION_COOKIE_KEYS is required");
  const cached = keyringCache.get(raw);
  if (cached) return cached;
  const keyring = parseSessionCookieKeys(raw);
  keyringCache.set(raw, keyring);
  return keyring;
}

function secondsEnv(value: string | undefined, fallback: number): number {
  if (!value?.trim()) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function sessionRefreshLeewayMs(env: Env): number {
  return (
    secondsEnv(env.SESSION_REFRESH_LEEWAY_SECONDS, DEFAULT_SESSION_REFRESH_LEEWAY_SECONDS) * 1000
  );
}

export function sessionTouchIntervalMs(env: Env): number {
  return (
    secondsEnv(env.SESSION_TOUCH_INTERVAL_SECONDS, DEFAULT_SESSION_TOUCH_INTERVAL_SECONDS) * 1000
  );
}

/** Host the cookie is bound to: the browser-facing `Host` header. */
export function sessionCookieHost(request: Request): string {
  return normalizeSessionHost(requestPublicHost(request));
}

export function sessionDeadlineOf(payload: SessionCookieData): number {
  return Math.min(payload.idleExpiresAt, payload.absoluteExpiresAt, payload.refreshExpiresAt);
}

type RefreshOutcome =
  | { kind: "ok"; accessToken: string; refreshToken: string; expiresIn: number }
  | { kind: "invalid"; detail: string }
  | { kind: "transient"; detail: string };

async function refreshAtZitadel(env: Env, payload: SessionCookieData): Promise<RefreshOutcome> {
  const clientId = env.ZITADEL_CLIENT_ID?.trim();
  const issuer = env.ZITADEL_ISSUER?.trim().replace(/\/+$/, "");
  if (!clientId || !issuer) {
    return { kind: "transient", detail: "ZITADEL client/issuer configuration is missing" };
  }
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: payload.refreshToken,
    client_id: clientId,
  });
  let response: Response;
  try {
    response = await fetchWithTimeout(
      `${issuer}/oauth/v2/token`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
      },
      HTTP_BUDGETS.authFlow,
    );
  } catch (cause) {
    return {
      kind: "transient",
      detail: cause instanceof Error ? cause.message : "ZITADEL refresh request failed",
    };
  }
  let parsed: {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };
  try {
    parsed = (await response.json()) as typeof parsed;
  } catch {
    parsed = {};
  }
  if (response.status >= 500 || response.status === 429) {
    return {
      kind: "transient",
      detail: `ZITADEL refresh answered ${response.status}`,
    };
  }
  if (!response.ok) {
    return {
      kind: "invalid",
      detail:
        parsed.error_description ?? parsed.error ?? `ZITADEL refresh answered ${response.status}`,
    };
  }
  const accessToken = parsed.access_token?.trim() ?? "";
  const expiresIn = parsed.expires_in;
  if (
    !accessToken ||
    typeof expiresIn !== "number" ||
    !Number.isFinite(expiresIn) ||
    expiresIn <= 0
  ) {
    return { kind: "transient", detail: "ZITADEL refresh response was incomplete" };
  }
  return {
    kind: "ok",
    accessToken,
    // RFC 6749 makes refresh_token optional in a refresh response; ZITADEL normally rotates it.
    refreshToken: parsed.refresh_token?.trim() || payload.refreshToken,
    expiresIn,
  };
}

async function setCookiesFor(
  request: Request,
  env: Env,
  payload: SessionCookieData,
  now: number,
): Promise<string[]> {
  const keyring = keyringFor(env);
  const ciphertext = await encryptSessionCookieData(payload, keyring, {
    host: sessionCookieHost(request),
  });
  return buildSessionSetCookieHeaders(
    ciphertext,
    sessionCookieMaxAgeSeconds(payload, now),
    payload.csrf,
    request.headers.get("cookie") ?? undefined,
  );
}

/**
 * Resolve the session cookie on an incoming request. Expiry is evaluated from the authenticated payload; a
 * near-expiry access token is refreshed once here. Set-Cookie headers returned on success are applied to the
 * response by the proxy (refresh or an idle-deadline slide), never emitted on a failure path.
 */
export async function resolveEdgeSession(
  request: Request,
  env: Env,
  now: number = Date.now(),
): Promise<EdgeSessionOutcome> {
  const cookieHeader = request.headers.get("cookie");
  const read = readSessionCookieHeader(cookieHeader ?? undefined);
  if (read.kind === "none") return { kind: "none" };
  if (read.kind !== "ok" || !read.value) {
    return { kind: "invalid", reason: "malformed_cookie", detail: read.detail };
  }
  let keyring: SessionKeyring;
  try {
    keyring = keyringFor(env);
  } catch (cause) {
    return {
      kind: "transient",
      detail: cause instanceof Error ? cause.message : "session key configuration error",
    };
  }
  let host: string;
  try {
    host = sessionCookieHost(request);
  } catch {
    return { kind: "invalid", reason: "host_missing" };
  }
  const decoded = await decryptSessionCookie(read.value, keyring, { host, now });
  if (!decoded.ok) {
    if (decoded.reason === "expired") {
      return { kind: "invalid", reason: `expired_${decoded.detail ?? "deadline"}` };
    }
    return { kind: "invalid", reason: decoded.reason };
  }

  let payload = decoded.payload;
  let refreshed = false;
  const setCookies: string[] = [];
  if (sessionNeedsRefresh(payload, now, sessionRefreshLeewayMs(env))) {
    const refresh = await refreshAtZitadel(env, payload);
    if (refresh.kind === "transient") return { kind: "transient", detail: refresh.detail };
    if (refresh.kind === "invalid") {
      return { kind: "invalid", reason: "refresh_failed", detail: refresh.detail };
    }
    payload = {
      ...touchSession(payload, now),
      accessToken: refresh.accessToken,
      accessExpiresAt: sessionAccessExpiresAt(now, refresh.expiresIn),
      refreshToken: refresh.refreshToken,
    };
    refreshed = true;
    try {
      setCookies.push(...(await setCookiesFor(request, env, payload, now)));
    } catch (cause) {
      return {
        kind: "transient",
        detail: cause instanceof Error ? cause.message : "session re-encryption failed",
      };
    }
  } else if (sessionNeedsTouch(payload, now, sessionTouchIntervalMs(env))) {
    payload = touchSession(payload, now);
    try {
      setCookies.push(...(await setCookiesFor(request, env, payload, now)));
    } catch (cause) {
      return {
        kind: "transient",
        detail: cause instanceof Error ? cause.message : "session re-encryption failed",
      };
    }
  }

  const verified = await parseAccessToken(payload.accessToken, env);
  if (verified.kind === "invalid") {
    if (verified.reason === "verification_error") {
      return { kind: "transient", detail: "access token verification infrastructure failed" };
    }
    return { kind: "invalid", reason: "invalid_access_token", detail: verified.detail };
  }
  if (verified.kind !== "ok") {
    return { kind: "invalid", reason: "invalid_access_token" };
  }
  return {
    kind: "ok",
    payload,
    context: verified.context,
    accessToken: payload.accessToken,
    setCookies,
    refreshed,
  };
}

/** Revoke a refresh token at ZITADEL. Returns false (never throws) so logout can still clear the browser cookie. */
export async function revokeRefreshTokenAtZitadel(
  env: Env,
  refreshToken: string,
): Promise<{ revoked: boolean; detail?: string }> {
  const issuer = env.ZITADEL_ISSUER?.trim().replace(/\/+$/, "");
  const clientId = env.ZITADEL_CLIENT_ID?.trim();
  if (!issuer || !clientId)
    return { revoked: false, detail: "ZITADEL client/issuer not configured" };
  try {
    const response = await fetchWithTimeout(
      `${issuer}/oauth/v2/revoke`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          token: refreshToken,
          token_type_hint: "refresh_token",
          client_id: clientId,
        }),
      },
      HTTP_BUDGETS.authFlow,
    );
    return response.ok
      ? { revoked: true }
      : { revoked: false, detail: `ZITADEL revoke answered ${response.status}` };
  } catch (cause) {
    return {
      revoked: false,
      detail: cause instanceof Error ? cause.message : "ZITADEL revoke request failed",
    };
  }
}

function noStoreJson(body: unknown, status: number, setCookies: string[] = []): Response {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  for (const cookie of setCookies) headers.append("Set-Cookie", cookie);
  return new Response(JSON.stringify(body), { status, headers });
}

export const SESSION_REFRESH_PATH = "/api/auth/session/refresh";
export const LOGOUT_PATH_RE = /^\/api\/auth\/[^/]+\/logout$/;

/**
 * Dedicated refresh endpoint: the client's Web Locks critical section calls this when a request answers 401, then
 * retries once with the newest cookie. A rotated cookie is the only Set-Cookie emitted; failures leave the cookie
 * alone (401 invalid refresh, 503 transient ZITADEL failure).
 */
export async function handleSessionRefreshEndpoint(
  request: Request,
  env: Env,
  now: number = Date.now(),
): Promise<Response> {
  if (originRefusalReason(request, env) !== "ok") {
    return noStoreJson({ error: "Origin not allowed" }, 403);
  }
  const cookieHeader = request.headers.get("cookie") ?? undefined;
  const read = readSessionCookieHeader(cookieHeader);
  if (read.kind !== "ok" || !read.value) {
    return noStoreJson({ error: "Authentication required", code: "session_invalid" }, 401);
  }
  let keyring: SessionKeyring;
  try {
    keyring = keyringFor(env);
  } catch (cause) {
    return noStoreJson(
      {
        error: cause instanceof Error ? cause.message : "Session configuration error",
        code: "session_config",
      },
      503,
    );
  }
  let host: string;
  try {
    host = sessionCookieHost(request);
  } catch {
    return noStoreJson({ error: "Authentication required", code: "session_invalid" }, 401);
  }
  const decoded = await decryptSessionCookie(read.value, keyring, { host, now });
  if (!decoded.ok) {
    return noStoreJson({ error: "Authentication required", code: "session_invalid" }, 401);
  }
  const payload = decoded.payload;
  if (!csrfHeaderMatches(request, payload.csrf)) {
    return noStoreJson({ error: "CSRF token missing or invalid" }, 403);
  }
  if (!sessionNeedsRefresh(payload, now, sessionRefreshLeewayMs(env))) {
    return noStoreJson({ data: { refreshed: false, expiresAt: sessionDeadlineOf(payload) } }, 200);
  }
  const refresh = await refreshAtZitadel(env, payload);
  if (refresh.kind === "transient") {
    return noStoreJson(
      {
        error: "Session refresh temporarily unavailable",
        code: "session_refresh_unavailable",
        detail: refresh.detail,
      },
      503,
    );
  }
  if (refresh.kind === "invalid") {
    return noStoreJson(
      { error: "Session could not be refreshed", code: "session_refresh_failed" },
      401,
    );
  }
  const next: SessionCookieData = {
    ...touchSession(payload, now),
    accessToken: refresh.accessToken,
    accessExpiresAt: sessionAccessExpiresAt(now, refresh.expiresIn),
    refreshToken: refresh.refreshToken,
  };
  let setCookies: string[];
  try {
    setCookies = await setCookiesFor(request, env, next, now);
  } catch (cause) {
    return noStoreJson(
      {
        error: cause instanceof Error ? cause.message : "Session re-encryption failed",
        code: "session_config",
      },
      503,
    );
  }
  return noStoreJson(
    { data: { refreshed: true, expiresAt: sessionDeadlineOf(next) } },
    200,
    setCookies,
  );
}

/**
 * Logout: exact-Origin check, CSRF when the cookie authenticates, revoke the refresh token at ZITADEL, and clear
 * the session/CSRF cookies. A ZITADEL revocation failure is reported as `revoked: false` but never prevents the
 * browser cookie from being cleared.
 */
export async function handleLogoutEndpoint(
  request: Request,
  env: Env,
  _now: number = Date.now(),
): Promise<Response> {
  if (originRefusalReason(request, env) !== "ok") {
    return noStoreJson({ error: "Origin not allowed" }, 403);
  }
  const cookieHeader = request.headers.get("cookie") ?? undefined;
  const read = readSessionCookieHeader(cookieHeader);
  let payload: SessionCookieData | null = null;
  if (read.kind === "ok" && read.value) {
    let keyring: SessionKeyring;
    try {
      keyring = keyringFor(env);
    } catch (cause) {
      return noStoreJson(
        {
          error: cause instanceof Error ? cause.message : "Session configuration error",
          code: "session_config",
        },
        503,
      );
    }
    let host: string;
    try {
      host = sessionCookieHost(request);
    } catch {
      host = "";
    }
    if (host) {
      // `now: 0` authenticates an expired payload so logout can still revoke its refresh token.
      const decoded = await decryptSessionCookie(read.value, keyring, { host, now: 0 });
      if (decoded.ok) payload = decoded.payload;
    }
  }
  if (payload && !csrfHeaderMatches(request, payload.csrf)) {
    return noStoreJson({ error: "CSRF token missing or invalid" }, 403);
  }
  let revoked = false;
  let detail: string | undefined;
  if (payload) {
    const result = await revokeRefreshTokenAtZitadel(env, payload.refreshToken);
    revoked = result.revoked;
    detail = result.detail;
  }
  const headers = new Headers({
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  for (const cookie of buildSessionClearCookieHeaders(cookieHeader)) {
    headers.append("Set-Cookie", cookie);
  }
  return new Response(JSON.stringify({ data: { revoked }, ...(detail ? { detail } : {}) }), {
    status: 200,
    headers,
  });
}
