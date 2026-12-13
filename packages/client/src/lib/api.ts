import { DEV_ERROR_HINTS, TRANSPORT_FALLBACK } from "@noname/catalog/error-labels";
import { apiErrorSchema, apiSuccessSchema } from "@noname/contracts";
import type { z } from "zod";
import { apiHeaders, redirectToLoginAfterUnauthorized } from "../auth/session";
import { isLocalDevHost } from "./dev-host";

/** The error envelope, from the contract (falls back to the legacy `message` key for older routes). */
export type ApiErrorBody = z.infer<typeof apiErrorSchema> & { message?: string };

/** A failure the server classified: the envelope's `code` is carried, never the message alone. */
export class ApiFailureError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ApiFailureError";
  }
}

/**
 * Thrown when the API answers 401.
 *
 * The message is whatever the server said; `DEFAULT_ERROR_MESSAGES.sessionExpired` is only the fallback for a
 * 401 whose body carried no envelope. No copy is written here — see `@noname/catalog/error-labels`.
 */
export class ApiAuthError extends ApiFailureError {
  // Explicit `string`: the catalog literal would otherwise narrow the parameter to one exact sentence.
  constructor(message: string = TRANSPORT_FALLBACK.unauthorized, code = "UNAUTHORIZED") {
    super(message, code, 401);
    this.name = "ApiAuthError";
  }
}

/** Thrown when the API returns 409 — optimistic-lock conflict. */
export class ApiConflictError extends ApiFailureError {
  constructor(message: string, code = "CONFLICT") {
    super(message, code, 409);
    this.name = "ApiConflictError";
  }
}

export function isAuthError(err: unknown): boolean {
  if (err instanceof ApiAuthError) return true;
  // The code, not the wording: a message is not a contract.
  return err instanceof ApiFailureError && err.code === "UNAUTHORIZED";
}

/** Turn browser "Failed to fetch" into something actionable in the UI. */
export function formatApiError(err: unknown, context?: string): string {
  const prefix = context ? `${context}: ` : "";
  if (err instanceof Error) {
    const msg = err.message;
    const dev = isLocalDevHost();
    if (msg === "Failed to fetch" || msg === "NetworkError when attempting to fetch resource.") {
      // Dev instructions only where they can be followed: a shopper must not be told to run pnpm.
      return `${prefix}${dev ? DEV_ERROR_HINTS.unreachable : TRANSPORT_FALLBACK.unreachable}`;
    }
    if (msg.startsWith("Failed to fetch dynamically imported module")) {
      return `${prefix}${dev ? DEV_ERROR_HINTS.editorChunkFailed : TRANSPORT_FALLBACK.editorChunkFailed}`;
    }
    return `${prefix}${msg}`;
  }
  return `${prefix}${String(err)}`;
}

function mergeHeaders(init: RequestInit): Headers {
  const headers = new Headers(apiHeaders() as Record<string, string>);
  if (init.headers) {
    const extra = new Headers(init.headers);
    extra.forEach((value, key) => {
      headers.set(key, value);
    });
  }
  if (init.body instanceof FormData) {
    headers.delete("Content-Type");
  }
  return headers;
}

async function readApiError(res: Response): Promise<never> {
  // Read the envelope *before* deciding what the status means.
  //
  // A 401 is not only "you are not signed in": a refused sign-in is a 401 too, and the server's body
  // carries the one actionable thing it knows ("Invalid email or password", or a rate-limit/outage
  // reason). Discarding it here — the old behaviour — left the login form able to show nothing but the
  // sign-in prompt, so a wrong password looked like a navigation problem.
  let message: string | null = null;
  let code: string | null = null;
  try {
    const parsed = apiErrorSchema.safeParse(await res.json());
    if (parsed.success) {
      message = parsed.data.error;
      code = parsed.data.code;
    }
  } catch {
    // Non-JSON error body — the status is all there is.
  }
  if (res.status === 401) {
    redirectToLoginAfterUnauthorized();
    // `undefined` (not `null`) so ApiAuthError's own catalog default applies when the body was empty.
    throw new ApiAuthError(message ?? undefined, code ?? undefined);
  }
  if (res.status === 409) {
    throw new ApiConflictError(message ?? "HTTP 409", code ?? "CONFLICT");
  }
  throw new ApiFailureError(
    message ?? `HTTP ${res.status}`,
    code ?? `HTTP_${res.status}`,
    res.status,
  );
}

/** Authenticated fetch — throws with server error message when `!res.ok`. */
export async function apiFetch<T>(url: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: mergeHeaders(init),
    });
  } catch (err) {
    throw new Error(formatApiError(err));
  }
  if (!res.ok) {
    await readApiError(res);
  }
  if (res.status === 204) {
    return undefined as T;
  }
  return (await res.json()) as T;
}

/** Like `apiFetch` but returns `null` on 404 instead of throwing. */
export async function apiFetchOptional<T>(url: string, init: RequestInit = {}): Promise<T | null> {
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: mergeHeaders(init),
    });
  } catch (err) {
    throw new Error(formatApiError(err));
  }
  if (res.status === 404) return null;
  if (!res.ok) {
    await readApiError(res);
  }
  if (res.status === 204) {
    return null;
  }
  return (await res.json()) as T;
}

/**
 * Unwrap `{ data: T }` from an API response, using the contract's envelope schema.
 *
 * A bare array or a differently-named key now fails as "not an envelope" rather than a bare "Missing data".
 */
export function unwrapData<T>(body: unknown): T {
  const parsed = apiSuccessSchema.safeParse(body);
  if (!parsed.success) {
    throw new Error("Response is not a { data } envelope");
  }
  return parsed.data.data as T;
}

/**
 * Any response schema: `{ parse(value) }`. Structural so the transport needs no zod dependency of its own —
 * the contract package supplies the instance.
 */
export type ResponseSchema<T> = { parse(value: unknown): T };

/**
 * `apiFetch` + unwrap `{ data }` + **parse**.
 *
 * `apiFetchData` returns `(await res.json()) as T`: a type cannot fail at runtime, so a renamed or removed
 * server field became `undefined` in the client instead of an error at the boundary. This entry point keeps the
 * schema's guarantee where a schema exists; routes still on the cast are the shrinking allowlist from CON-03.
 */
export async function apiFetchDataParsed<T>(
  url: string,
  schema: ResponseSchema<T>,
  init: RequestInit = {},
): Promise<T> {
  try {
    return schema.parse(unwrapData(await apiFetch<{ data?: unknown }>(url, init)));
  } catch (error) {
    // A transport failure keeps its identity: it carries the status and the envelope's code, and wrapping it as a contract
    // mismatch destroyed both — a 404 became "did not match its contract" (CON-04 at the boundary).
    if (error instanceof ApiFailureError) throw error;
    // Envelope failures are already precise; do not wrap them as a payload mismatch.
    if (
      error instanceof Error &&
      /not a \{ data \} envelope|Missing data in API response/.test(error.message)
    ) {
      throw error;
    }
    throw new Error(
      `API response from ${url} did not match its contract: ${describeParseError(error)}`,
    );
  }
}

function describeParseError(error: unknown): string {
  if (error && typeof error === "object" && "issues" in error) {
    const issues = (error as { issues?: Array<{ path?: unknown[]; message?: string }> }).issues;
    if (Array.isArray(issues)) {
      return issues
        .slice(0, 3)
        .map(
          (issue) => `${(issue.path ?? []).join(".") || "(root)"}: ${issue.message ?? "invalid"}`,
        )
        .join("; ");
    }
  }
  return error instanceof Error ? error.message : String(error);
}

/** `apiFetch` + unwrap `{ data: T }`. */
export async function apiFetchData<T>(url: string, init: RequestInit = {}): Promise<T> {
  return unwrapData(await apiFetch<{ data?: T }>(url, init));
}

/** `apiFetchOptional` + unwrap `{ data: T }`; null when 404 or missing data. */
export async function apiFetchDataOptional<T>(
  url: string,
  init: RequestInit = {},
): Promise<T | null> {
  const body = await apiFetchOptional<{ data?: T }>(url, init);
  return body?.data ?? null;
}

/** `apiFetchDataOptional` + the contract: null when the endpoint is absent, a typed error when the payload drifted. */
export async function apiFetchDataOptionalParsed<T>(
  url: string,
  schema: ResponseSchema<T>,
  init: RequestInit = {},
): Promise<T | null> {
  const body = await apiFetchOptional<{ data?: unknown }>(url, init);
  // "Absent" is one thing across the family: `apiFetchDataOptional` maps both `undefined` and `null` to null.
  if (!body || body.data === undefined || body.data === null) return null;
  try {
    return schema.parse(body.data);
  } catch (error) {
    throw new Error(
      `API response from ${url} did not match its contract: ${describeParseError(error)}`,
    );
  }
}

/** PUT/POST/DELETE with no response body. */
export async function apiFetchVoid(url: string, init: RequestInit = {}): Promise<void> {
  await apiFetch<void>(url, init);
}

/** Authenticated fetch that returns the raw response text (CSV exports, downloads). */
export async function apiFetchText(url: string, init: RequestInit = {}): Promise<string> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, headers: mergeHeaders(init) });
  } catch (err) {
    throw new Error(formatApiError(err));
  }
  if (!res.ok) {
    await readApiError(res);
  }
  return await res.text();
}
