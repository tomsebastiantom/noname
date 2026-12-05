import type { z } from "zod";
import { ValidationError } from "../kernel/errors/domain-error";

/** Parse Zod input or throw `ValidationError` — use in route handlers instead of ad-hoc `c.json`. */
export function parseBody<T>(result: z.ZodSafeParseResult<T>, label: string): T {
  if (!result.success) {
    throw new ValidationError("body", `Invalid ${label}`);
  }
  return result.data;
}

/**
 * Parse a Zod **query string / path parameter** result, or throw a `ValidationError`.
 *
 * The twin of `parseBody`, and it exists for one reason: `schema.parse(...)` inside a Hono handler throws a raw
 * `ZodError`, which the domain error mapper does not know — so `?target=poster` or `?limit=0` answered **500** while the
 * route's own contract said 400. Every query a route parses goes through here so a malformed request is a named 400.
 */
export function parseQuery<T>(result: z.ZodSafeParseResult<T>, label: string): T {
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new ValidationError(issue?.path.join(".") || label, issue?.message ?? `Invalid ${label}`);
  }
  return result.data;
}
