import {
  type ApiError,
  apiDeletedSchema,
  apiErrorSchema,
  apiSuccessSchema,
} from "@noname/contracts";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

export function ok<T>(c: Context, data: T, status: ContentfulStatusCode = 200) {
  // Parsed on the way out so a helper that drifts from the contract fails here, not at the client's call site.
  return c.json(apiSuccessSchema.parse({ data }), status);
}

export function created<T>(c: Context, data: T) {
  return c.json(apiSuccessSchema.parse({ data }), 201);
}

export function notFound(c: Context, message = "not found") {
  return error(c, message, 404);
}

/**
 * The code for a failure a route did not classify.
 *
 * A route may pass a specific code; when it does not, the client still gets a stable discriminator derived from the
 * status instead of having to match the message (CON-04).
 */
const CODE_BY_STATUS: Record<number, string> = {
  400: "BAD_REQUEST",
  401: "UNAUTHORIZED",
  403: "FORBIDDEN",
  404: "NOT_FOUND",
  409: "CONFLICT",
  422: "UNPROCESSABLE",
  429: "RATE_LIMITED",
  500: "INTERNAL_ERROR",
  502: "BAD_GATEWAY",
  503: "SERVICE_UNAVAILABLE",
  504: "GATEWAY_TIMEOUT",
};

/**
 * The code a status maps to when a route does not name one.
 *
 * Exported because a route that must carry domain detail beside the envelope (a validation refusal's `issues`)
 * has to emit the **same** discriminator `error()` would, and a second copy of this table is exactly the drift
 * the envelope exists to prevent.
 */
export function errorCodeForStatus(status: ContentfulStatusCode): string {
  return CODE_BY_STATUS[status] ?? (status >= 500 ? "INTERNAL_ERROR" : "REQUEST_FAILED");
}

export function error(
  c: Context,
  message = "internal error",
  status: ContentfulStatusCode = 500,
  code?: ApiError["code"],
) {
  const resolved = code ?? errorCodeForStatus(status);
  return c.json(apiErrorSchema.parse({ error: message, code: resolved }), status);
}

export function noContent(c: Context) {
  return c.body(null, 204);
}

export function deleted(c: Context, status: ContentfulStatusCode = 200) {
  return c.json(apiDeletedSchema.parse({ deleted: true }), status);
}
