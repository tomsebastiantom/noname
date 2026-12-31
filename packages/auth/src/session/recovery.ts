/**
 * Browser-safe cookie-session recovery for every browser transport.
 *
 * Normal requests that use the encrypted session cookie answer the retryable 401 `session_refresh_required` when
 * the access token is near expiry; the edge never calls ZITADEL on an ordinary request. This module owns the one
 * recovery implementation used by the client API layer, the extension transport, forms, replay, avatar and loader
 * paths:
 *
 * - one Web Locks critical section per browser + an in-flight promise keyed by the refresh endpoint -> concurrent
 *   401s share ONE refresh call;
 * - one retry of the original request with the newest cookie after a successful refresh;
 * - only an explicit 401 `session_refresh_failed` is a true failure; 403/429/5xx/network are transient and never
 *   trigger `onInvalid` (no logout/revocation);
 * - transient failure answers a synthetic 503 `SESSION_REFRESH_UNAVAILABLE` response so callers surface an error
 *   and keep the browser cookie;
 * - retryable refresh failures never throw and never clear caller state.
 *
 * It is browser-safe (no Node import) and exported as `@noname/auth/session-recovery`.
 */

import { fetchWithTimeout } from "@noname/http";
import { readCsrfCookie } from "./browser-cookie";

export type SessionRefreshOutcome = "refreshed" | "invalid" | "transient";

export type SessionFetchImpl = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface SessionRefreshRequestOptions {
  /** Dedicated refresh endpoint; callers derive it from `@noname/contracts`. */
  refreshPath: string;
  /** One-attempt fetch used for the original request, the refresh call and the single retry. */
  fetchImpl?: SessionFetchImpl;
  /** Base URL for relative request URLs in tests/non-window contexts. */
  origin?: string;
}

export interface SessionRecoveryFetchOptions extends SessionRefreshRequestOptions {
  /** Called only on an explicit invalid refresh or a retry that still answers 401. */
  onInvalid?: () => void | Promise<void>;
  /** Per-attempt timeout applied when no custom `fetchImpl` is supplied. */
  timeoutMs?: number;
}

const REFRESH_LOCK = "noname-session-refresh";

/**
 * Paths whose 401 is a credential answer, not an expired browser session. Kept in the shared helper so every
 * transport classifies the same endpoints the same way.
 */
const PUBLIC_AUTH_PATHS: readonly RegExp[] = [
  /^\/api\/auth\/[^/]+\/(?:login|register|callback|config)$/,
  /^\/api\/auth\/[^/]+\/password-reset\//,
  /^\/api\/auth\/[^/]+\/mfa\/verify$/,
  /^\/api\/auth\/[^/]+\/idp\/[^/]+\/start$/,
  /^\/api\/auth\/logout$/,
  /^\/api\/signup(?:\/|$)/,
  /^\/api\/tenants\//,
  /^\/api\/flags\/(?:public|stream|evaluate)/,
  /^\/api\/notifications\/(?:webhooks|unsubscribe)/,
  /^\/api\/forms\/public\//,
];

function sessionHintPresent(): boolean {
  if (typeof document === "undefined") return false;
  return readCsrfCookie(document.cookie) !== null;
}

export function shouldCoordinateSessionRecovery(
  url: string,
  origin?: string,
  refreshPath?: string,
): boolean {
  if (!sessionHintPresent()) return false;
  let pathname: string;
  try {
    pathname = new URL(url, origin ?? "http://localhost").pathname;
  } catch {
    return false;
  }
  if (!pathname.startsWith("/api/")) return false;
  if (refreshPath && pathname === refreshPath) return false;
  return !PUBLIC_AUTH_PATHS.some((pattern) => pattern.test(pathname));
}

function withRefreshLock<T>(work: () => Promise<T>): Promise<T> {
  const locks =
    typeof navigator !== "undefined"
      ? (
          navigator as Navigator & {
            locks?: { request<R>(name: string, callback: () => Promise<R>): Promise<R> };
          }
        ).locks
      : undefined;
  if (locks && typeof locks.request === "function") {
    return locks.request(REFRESH_LOCK, () => work());
  }
  return work();
}

function fetcherFor(
  options: SessionRefreshRequestOptions & { timeoutMs?: number },
): SessionFetchImpl {
  if (options.fetchImpl) return options.fetchImpl;
  if (options.timeoutMs) {
    return (input, init) => fetchWithTimeout(input, init, options.timeoutMs);
  }
  return (input, init) => fetch(input, init);
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return (input as Request).url;
}

async function requestRefresh(
  options: SessionRefreshRequestOptions,
): Promise<SessionRefreshOutcome> {
  const headers = new Headers({ "Content-Type": "application/json" });
  const csrf = typeof document !== "undefined" ? readCsrfCookie(document.cookie) : null;
  if (csrf) headers.set("x-csrf-token", csrf);
  try {
    const response = await fetcherFor(options)(options.refreshPath, {
      method: "POST",
      headers,
      credentials: "same-origin",
      body: "{}",
    });
    if (response.ok) return "refreshed";
    let code: string | null = null;
    try {
      const body = (await response.json()) as { code?: unknown };
      if (typeof body.code === "string") code = body.code;
    } catch {
      // Non-JSON failure body: the status alone cannot prove a dead refresh token.
    }
    // Only the explicit invalid-refresh answer is a logout signal. 401 without that code, 403 (CSRF/origin),
    // 429 and every 5xx/network failure are transient so the cookie is kept and no revocation is attempted.
    if (response.status === 401 && code === "session_refresh_failed") return "invalid";
    return "transient";
  } catch {
    return "transient";
  }
}

const refreshInFlight = new Map<string, Promise<SessionRefreshOutcome>>();

/** One refresh per browser burst: concurrent callers share the in-flight promise inside the Web Locks section. */
export function refreshSessionOnce(
  options: SessionRefreshRequestOptions,
): Promise<SessionRefreshOutcome> {
  const existing = refreshInFlight.get(options.refreshPath);
  if (existing) return existing;
  const pending = withRefreshLock(() => requestRefresh(options)).finally(() => {
    refreshInFlight.delete(options.refreshPath);
  });
  refreshInFlight.set(options.refreshPath, pending);
  return pending;
}

function sessionRecoveryUnavailableResponse(): Response {
  return Response.json(
    { error: "Session refresh temporarily unavailable", code: "SESSION_REFRESH_UNAVAILABLE" },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}

/**
 * Fetch with the shared session recovery: on a recoverable 401, refresh once under Web Locks and retry once.
 * Transient refresh failures return 503 without calling `onInvalid`; explicit invalid refresh/retry-401 calls
 * `onInvalid` (when given) and returns the 401 response with the caller's body intact.
 */
export async function fetchWithSessionRecovery(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  options: SessionRecoveryFetchOptions,
): Promise<Response> {
  const fetcher = fetcherFor(options);
  const response = await fetcher(input, init ?? {});
  if (
    response.status !== 401 ||
    !shouldCoordinateSessionRecovery(requestUrl(input), options.origin, options.refreshPath)
  ) {
    return response;
  }
  const outcome = await refreshSessionOnce(options);
  if (outcome === "transient") return sessionRecoveryUnavailableResponse();
  if (outcome === "invalid") {
    await options.onInvalid?.();
    return response;
  }
  const retried = await fetcher(input, init ?? {});
  if (retried.status !== 401) return retried;
  await options.onInvalid?.();
  return retried;
}
