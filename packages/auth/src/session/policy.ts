/**
 * Session deadline and refresh policy helpers.
 *
 * The encrypted payload carries every deadline (idle, refresh cap, absolute). These helpers compute them at login
 * and slide the idle deadline on activity without ever extending the absolute one.
 */

import type { SessionCookieData } from "./cookie-codec";

/**
 * Defaults for the shared-host deployment (admin and storefront share one host until the deferred host split).
 * The stricter admin window is applied to every session so an admin login is not long-lived by accident; a
 * deployment may tune both with `SESSION_IDLE_SECONDS` / `SESSION_ABSOLUTE_SECONDS`.
 */
export const DEFAULT_SESSION_IDLE_SECONDS = 12 * 60 * 60;
export const DEFAULT_SESSION_ABSOLUTE_SECONDS = 7 * 24 * 60 * 60;

/** Refresh the access token when it is this close to expiry. */
export const DEFAULT_SESSION_REFRESH_LEEWAY_SECONDS = 120;
/** Persist an idle-deadline slide at most once per this interval rather than on every request. */
export const DEFAULT_SESSION_TOUCH_INTERVAL_SECONDS = 300;

export interface SessionDeadlines {
  idleExpiresAt: number;
  refreshExpiresAt: number;
  absoluteExpiresAt: number;
}

export function sessionDeadlines(input: {
  now: number;
  idleSeconds: number;
  absoluteSeconds: number;
}): SessionDeadlines {
  if (!(input.idleSeconds > 0) || !(input.absoluteSeconds > 0)) {
    throw new Error("session idle/absolute seconds must be positive");
  }
  const absoluteExpiresAt = input.now + input.absoluteSeconds * 1000;
  return {
    idleExpiresAt: Math.min(input.now + input.idleSeconds * 1000, absoluteExpiresAt),
    // The app's local policy cap. ZITADEL does not expose the refresh token's own expiry; a rejected refresh
    // is the authority, and the cap never exceeds the absolute session deadline.
    refreshExpiresAt: absoluteExpiresAt,
    absoluteExpiresAt,
  };
}

export function sessionAccessExpiresAt(now: number, expiresInSeconds: number): number {
  if (!(expiresInSeconds > 0)) {
    throw new Error("access token expires_in must be positive");
  }
  return now + expiresInSeconds * 1000;
}

/** The nearest enforced session deadline (idle, absolute or refresh cap), epoch milliseconds. */
export function sessionDeadlineOf(
  payload: Pick<SessionCookieData, "idleExpiresAt" | "absoluteExpiresAt" | "refreshExpiresAt">,
): number {
  return Math.min(payload.idleExpiresAt, payload.absoluteExpiresAt, payload.refreshExpiresAt);
}

/**
 * Strict positive-integer env parser shared by the auth origin and the edge. A blank value means "use the
 * default"; a present-but-invalid value (`0`, `-1`, `12abc`, `1.5`) throws — configuration must fail closed,
 * never silently fall back to a different lifetime than the operator wrote.
 */
export function parsePositiveIntEnv(
  raw: string | undefined,
  fallback: number,
  name: string,
): number {
  const trimmed = raw?.trim();
  if (!trimmed) return fallback;
  if (!/^[1-9]\d*$/.test(trimmed)) {
    throw new Error(`${name} must be a positive whole number`);
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`${name} is outside the safe integer range`);
  }
  return parsed;
}

/** Slide the idle deadline by the original idle window, capped by the absolute deadline. */
export function touchSession(payload: SessionCookieData, now: number): SessionCookieData {
  const idleWindowMs = Math.max(payload.idleExpiresAt - payload.lastSeenAt, 1);
  return {
    ...payload,
    lastSeenAt: now,
    idleExpiresAt: Math.min(now + idleWindowMs, payload.absoluteExpiresAt),
  };
}

export function sessionNeedsRefresh(
  payload: Pick<SessionCookieData, "accessExpiresAt">,
  now: number,
  leewayMs: number,
): boolean {
  return now + leewayMs >= payload.accessExpiresAt;
}

export function sessionNeedsTouch(
  payload: Pick<SessionCookieData, "lastSeenAt">,
  now: number,
  touchIntervalMs: number,
): boolean {
  return now - payload.lastSeenAt >= touchIntervalMs;
}
