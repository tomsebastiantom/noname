import {
  buildSessionSetCookieHeaders,
  DEFAULT_SESSION_ABSOLUTE_SECONDS,
  DEFAULT_SESSION_IDLE_SECONDS,
  encryptSessionCookieData,
  normalizeSessionHost,
  parseSessionCookieKeys,
  randomSessionToken,
  sessionAccessExpiresAt,
  SESSION_COOKIE_SURFACE,
  sessionCookieMaxAgeSeconds,
  sessionDeadlines,
  type SessionKeyring,
  type SessionCookieData,
} from "@noname/auth";
import type { Context } from "hono";
import { ServiceUnavailableError } from "../../../kernel/errors/domain-error";

/**
 * Auth-origin side of the encrypted session cookie.
 *
 * The origin creates the cookie once, at completed password/MFA/OAuth login, using the shared runtime-neutral
 * codec and the same key configuration as the edge. It never decrypts or refreshes the cookie afterwards: the edge
 * BFF is the sole decrypt/refresh/reissue owner, so only one component ever calls ZITADEL with a refresh token.
 */

function positiveSeconds(value: string | undefined, fallback: number): number {
  if (!value?.trim()) return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new ServiceUnavailableError(
      "SESSION_IDLE_SECONDS and SESSION_ABSOLUTE_SECONDS must be positive whole seconds",
    );
  }
  return parsed;
}

function sessionKeyringFromEnv(): SessionKeyring {
  try {
    return parseSessionCookieKeys(process.env.SESSION_COOKIE_KEYS);
  } catch (error) {
    throw new ServiceUnavailableError(
      error instanceof Error ? error.message : "SESSION_COOKIE_KEYS is not configured",
    );
  }
}

function idleSeconds(): number {
  return positiveSeconds(process.env.SESSION_IDLE_SECONDS, DEFAULT_SESSION_IDLE_SECONDS);
}

function absoluteSeconds(): number {
  return positiveSeconds(process.env.SESSION_ABSOLUTE_SECONDS, DEFAULT_SESSION_ABSOLUTE_SECONDS);
}

/** The browser-facing host the cookie is bound to: edge-forwarded public host first, then the Host header. */
export function sessionHostForRequest(c: Context): string {
  const forwarded = c.req.header("x-forwarded-host")?.split(",")[0];
  const host = forwarded || c.req.header("host") || new URL(c.req.url).host;
  try {
    return normalizeSessionHost(host);
  } catch {
    throw new ServiceUnavailableError("Cannot determine the public host for the session cookie");
  }
}

export interface CompletedLoginTokens {
  orgId: string;
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  userId: string;
}

/**
 * Build the encrypted payload and append the cookie headers to the response. Returns the payload for audit/log-free
 * callers; the token values themselves are never returned to the browser body.
 */
export async function appendSessionCookie(
  c: Context,
  input: CompletedLoginTokens,
): Promise<SessionCookieData> {
  const now = Date.now();
  const keyring = sessionKeyringFromEnv();
  const deadlines = sessionDeadlines({
    now,
    idleSeconds: idleSeconds(),
    absoluteSeconds: absoluteSeconds(),
  });
  const host = sessionHostForRequest(c);
  const payload: SessionCookieData = {
    v: 1,
    kid: keyring.current.kid,
    uid: input.userId,
    orgId: input.orgId,
    accessToken: input.accessToken,
    accessExpiresAt: sessionAccessExpiresAt(now, input.expiresIn),
    refreshToken: input.refreshToken,
    refreshExpiresAt: deadlines.refreshExpiresAt,
    absoluteExpiresAt: deadlines.absoluteExpiresAt,
    idleExpiresAt: deadlines.idleExpiresAt,
    lastSeenAt: now,
    csrf: randomSessionToken(32),
  };
  const ciphertext = await encryptSessionCookieData(payload, keyring, {
    host,
    surface: SESSION_COOKIE_SURFACE,
  });
  const maxAge = sessionCookieMaxAgeSeconds(payload, now);
  const headers = buildSessionSetCookieHeaders(
    ciphertext,
    maxAge,
    payload.csrf,
    c.req.header("cookie"),
  );
  for (const header of headers) {
    c.header("Set-Cookie", header, { append: true });
  }
  return payload;
}
