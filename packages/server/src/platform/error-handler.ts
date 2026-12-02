import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { ConflictError, DomainError, ValidationError } from "../kernel/errors/domain-error";
import { isPostgresUniqueViolation } from "./postgres-errors";

export function handleDomainError(err: unknown, c: Context): Response | null {
  if (err instanceof DomainError) {
    return c.json(
      { error: err.message, code: err.code, details: err.details },
      err.httpStatus as ContentfulStatusCode,
    );
  }
  if (isPostgresUniqueViolation(err)) {
    // Fallback only — prefer upsert or ConflictError at the service that owns the insert.
    const conflict = new ConflictError("Resource already exists");
    return c.json(
      { error: conflict.message, code: conflict.code, details: conflict.details },
      conflict.httpStatus as ContentfulStatusCode,
    );
  }
  // A body that did not parse is the caller's mistake: `c.req.json()` raises JSON.parse's SyntaxError before any route-level validation can
  // run, so fifty-nine routes answered 500 for it while three caught it by hand.
  if (isMalformedJsonBody(err)) {
    const invalid = new ValidationError("body", "malformed JSON");
    return c.json(
      { error: invalid.message, code: invalid.code, details: invalid.details },
      invalid.httpStatus as ContentfulStatusCode,
    );
  }
  return null;
}

/** `JSON.parse` and nothing else: a syntax error raised while reading the request body. */
function isMalformedJsonBody(err: unknown): boolean {
  if (!(err instanceof SyntaxError)) return false;
  // `JSON.parse`'s own message names the parse; other SyntaxErrors do not.
  return /JSON/i.test(err.message);
}
