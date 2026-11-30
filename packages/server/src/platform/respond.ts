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
  return c.json(apiErrorSchema.parse({ error: message }), 404);
}

export function error(
  c: Context,
  message = "internal error",
  status: ContentfulStatusCode = 500,
  code?: ApiError["code"],
) {
  return c.json(apiErrorSchema.parse(code ? { error: message, code } : { error: message }), status);
}

export function noContent(c: Context) {
  return c.body(null, 204);
}

export function deleted(c: Context, status: ContentfulStatusCode = 200) {
  return c.json(apiDeletedSchema.parse({ deleted: true }), status);
}
