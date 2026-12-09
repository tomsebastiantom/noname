import {
  type SignupStatusResultDto,
  type SignupVerifyResultDto,
  tenantPath,
  tenantSignupRouteTable,
} from "@noname/contracts";
import { fetchWithTimeout } from "@noname/http";

/**
 * The public signup calls, typed by the contract's own route table.
 *
 * The URL is never spelled here: `tenantSignupRouteTable` is what the server mounts, so a moved path is one edit in
 * the contract and both sides follow. (The client's `/api/` path-literal ratchet counts hand-written paths, and a
 * second spelling is how the client and server drifted apart before.)
 *
 * Errors are a typed code, not a message: the form decides which field to mark from `SIGNUP_SLUG_TAKEN` etc., and a
 * message is prose that a UI must not branch on.
 */
export class SignupApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "SignupApiError";
  }

  /**
   * The status token a failure can still carry.
   *
   * `SIGNUP_PROVISIONING_UNAVAILABLE` (503) happens *after* the mailbox was proven and the row was stamped with a
   * token; without it the caller's only way back would be a second claim from scratch. The server includes it in
   * the error details for exactly that reason.
   */
  get statusToken(): string | null {
    const token = this.details?.statusToken;
    return typeof token === "string" && token.length > 0 ? token : null;
  }

  /** Seconds to wait, from the server's `details.retryAfterSeconds` (also sent as `Retry-After`). */
  get retryAfterSeconds(): number | null {
    const value = this.details?.retryAfterSeconds;
    return typeof value === "number" && value > 0 ? value : null;
  }
}

/** Codes the signup service can answer; anything else is treated as `unknown`. */
export const SIGNUP_ERROR_CODES = [
  "SIGNUP_INVALID_EMAIL",
  "SIGNUP_INVALID_SLUG",
  "SIGNUP_SLUG_RESERVED",
  "SIGNUP_SLUG_TAKEN",
  "SIGNUP_RATE_LIMITED",
  "SIGNUP_INVALID_TOKEN",
  "SIGNUP_UNVERIFIED",
  "SIGNUP_SUPERSEDED",
  "SIGNUP_NOT_RETRYABLE",
  "SIGNUP_PROVISIONING_UNAVAILABLE",
] as const;

export type SignupErrorCode = (typeof SIGNUP_ERROR_CODES)[number];

function isSignupErrorCode(code: string): code is SignupErrorCode {
  return (SIGNUP_ERROR_CODES as readonly string[]).includes(code);
}

async function call<T>(url: string, init: RequestInit, parse: (data: unknown) => T): Promise<T> {
  const response = await fetchWithTimeout(url, {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  const body = (await response.json().catch(() => null)) as {
    data?: unknown;
    error?: string;
    code?: string;
    details?: Record<string, unknown>;
  } | null;

  if (!response.ok) {
    const code = body?.code && isSignupErrorCode(body.code) ? body.code : "SIGNUP_REQUEST_FAILED";
    throw new SignupApiError(code, body?.error ?? `HTTP ${response.status}`, {
      ...body?.details,
      // The header is authoritative when both exist (details is for clients that never read headers).
      ...(response.headers.get("retry-after")
        ? { retryAfterSeconds: Number(response.headers.get("retry-after")) }
        : {}),
    });
  }
  return parse(body?.data);
}

/** `POST /api/signup` — always the same body, by design: it must not reveal whether the email exists. */
export async function requestSignup(input: {
  email: string;
  slug: string;
}): Promise<{ status: "pending_email" }> {
  return call(
    tenantSignupRouteTable.request.path,
    { method: tenantSignupRouteTable.request.method, body: JSON.stringify(input) },
    (data) => {
      const record = data as { status?: string } | null;
      if (record?.status !== "pending_email") {
        throw new SignupApiError("SIGNUP_REQUEST_FAILED", "Unexpected signup response");
      }
      return { status: "pending_email" as const };
    },
  );
}

/** `POST /api/signup/verify` — spends the link and starts the tenant. */
export async function verifySignup(token: string): Promise<SignupVerifyResultDto> {
  return call(
    tenantSignupRouteTable.verify.path,
    { method: tenantSignupRouteTable.verify.method, body: JSON.stringify({ token }) },
    (data) => tenantSignupRouteTable.verify.response.parse(data),
  );
}

/** `GET /api/signup/status` — provisioning progress for the poll screen. */
export async function fetchSignupStatus(statusToken: string): Promise<SignupStatusResultDto> {
  const url = `${tenantSignupRouteTable.status.path}?token=${encodeURIComponent(statusToken)}`;
  return call(url, { method: tenantSignupRouteTable.status.method }, (data) =>
    tenantSignupRouteTable.status.response.parse(data),
  );
}

/** `POST /api/signup/retry` — resume a setup that failed after verification. */
export async function retrySignup(statusToken: string): Promise<SignupVerifyResultDto> {
  return call(
    tenantSignupRouteTable.retry.path,
    { method: tenantSignupRouteTable.retry.method, body: JSON.stringify({ statusToken }) },
    (data) => tenantSignupRouteTable.retry.response.parse(data),
  );
}

/** `GET /api/signup/slug` — inline availability feedback. Slug existence is public (it is a hostname). */
export async function fetchSlugAvailability(
  slug: string,
): Promise<{ slug: string; available: boolean; reason: "taken" | "reserved" | "invalid" | null }> {
  const url = `${tenantPath(tenantSignupRouteTable.slug, {})}?slug=${encodeURIComponent(slug)}`;
  return call(url, { method: tenantSignupRouteTable.slug.method }, (data) =>
    tenantSignupRouteTable.slug.response.parse(data),
  );
}

/**
 * The signup session's client-side memory.
 *
 * `sessionStorage`, like the login flow's MFA hand-off: the status token is a bearer for one signup in one tab, and
 * it must survive a reload of the provisioning screen (people reload) without being readable by another tab that
 * somebody left signed in. The verification token is never stored — it arrives in the URL, is spent by the verify
 * call, and is stripped from the address bar immediately.
 */
const STATUS_TOKEN_KEY = "noname_signup_status_token";
const EMAIL_KEY = "noname_signup_email";

export function rememberSignup(input: { email: string; statusToken: string }): void {
  try {
    sessionStorage.setItem(STATUS_TOKEN_KEY, input.statusToken);
    sessionStorage.setItem(EMAIL_KEY, input.email);
  } catch {
    // Private mode / storage disabled: the flow still works in this page, it just cannot resume after a reload.
  }
}

export function forgotSignup(): void {
  try {
    sessionStorage.removeItem(STATUS_TOKEN_KEY);
    sessionStorage.removeItem(EMAIL_KEY);
  } catch {
    /* nothing to forget */
  }
}

export function rememberedSignup(): { statusToken: string | null; email: string | null } {
  try {
    return {
      statusToken: sessionStorage.getItem(STATUS_TOKEN_KEY),
      email: sessionStorage.getItem(EMAIL_KEY),
    };
  } catch {
    return { statusToken: null, email: null };
  }
}

/** The `?token=` the verification email carries. Read once, then removed from the URL (it is a credential). */
export function takeVerificationTokenFromUrl(): string | null {
  const url = new URL(window.location.href);
  const token = url.searchParams.get("token");
  if (!token) return null;
  url.searchParams.delete("token");
  window.history.replaceState({}, "", url.pathname + url.search + url.hash);
  return token;
}
