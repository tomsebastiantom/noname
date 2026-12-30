import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { ConflictError, DomainError, ValidationError } from "./domain-error";
import { isPostgresUniqueViolation } from "./postgres-errors";

export interface RequestErrorClassification {
  status: ContentfulStatusCode;
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

/**
 * The HTTP envelope and the trace classification share one decision. `handleDomainError` rendered a
 * response for DomainError, a unique-violation conflict and malformed JSON; tracing must mark those
 * same errors as 4xx/5xx without re-deriving the mapping from the response.
 */
export function classifyRequestError(err: unknown): RequestErrorClassification | null {
  if (err instanceof DomainError) {
    return {
      status: err.httpStatus,
      code: err.code,
      message: err.message,
      details: err.details,
    };
  }
  if (isPostgresUniqueViolation(err)) {
    // Fallback only — prefer upsert or ConflictError at the service that owns the insert.
    const conflict = new ConflictError("Resource already exists");
    return {
      status: conflict.httpStatus,
      code: conflict.code,
      message: conflict.message,
      details: conflict.details,
    };
  }
  // A body that did not parse is the caller's mistake: `c.req.json()` raises JSON.parse's SyntaxError before any route-level validation can
  // run, so fifty-nine routes answered 500 for it while three caught it by hand.
  if (isMalformedJsonBody(err)) {
    const invalid = new ValidationError("body", "malformed JSON");
    return {
      status: invalid.httpStatus,
      code: invalid.code,
      message: invalid.message,
      details: invalid.details,
    };
  }
  return null;
}

export function handleDomainError(err: unknown, c: Context): Response | null {
  const classified = classifyRequestError(err);
  if (!classified) return null;
  return c.json(
    { error: classified.message, code: classified.code, details: classified.details },
    classified.status,
  );
}

/** `JSON.parse` and nothing else: a syntax error raised while reading the request body. */
function isMalformedJsonBody(err: unknown): boolean {
  if (!(err instanceof SyntaxError)) return false;
  // `JSON.parse`'s own message names the parse; other SyntaxErrors do not.
  return /JSON/i.test(err.message);
}
