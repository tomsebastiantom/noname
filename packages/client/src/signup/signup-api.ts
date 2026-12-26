import {
  SIGNUP_STATUS_STEPS,
  type SignupRequestDto,
  type SignupStatusResultDto,
  type SignupVerifyResultDto,
  tenantPath,
  tenantSignupRouteTable,
} from "@noname/contracts";
import { fetchWithTimeout } from "@noname/http";
import { isSignupErrorCode, SignupApiError } from "./signup-errors";

/**
 * The public signup wire layer, typed by the contract's own route table.
 *
 * **Handlers only.** The component never imports these functions: `core/actions/signup.ts` calls them
 * and writes structured outcomes to `$state`. Keeping the HTTP edge in one module means the URL is
 * never spelled twice — `tenantSignupRouteTable` is what the server mounts, so a moved path is one
 * edit in the contract and both sides follow.
 */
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
export async function requestSignup(
  input: Pick<SignupRequestDto, "email" | "slug" | "defaultLocale">,
): Promise<{ status: "pending_email" }> {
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
  // Always negotiate the current (v2) step vocabulary. An old server ignores the query key and answers the
  // legacy six steps, which the open step-name contract still parses.
  const url = `${tenantSignupRouteTable.status.path}?token=${encodeURIComponent(statusToken)}&${SIGNUP_STATUS_STEPS.query}=${SIGNUP_STATUS_STEPS.current}`;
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
