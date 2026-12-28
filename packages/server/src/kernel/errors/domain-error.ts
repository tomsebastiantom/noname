import type { ContentfulStatusCode } from "hono/utils/http-status";

export class DomainError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly httpStatus: ContentfulStatusCode = 400,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "DomainError";
  }
}

export class NotFoundError extends DomainError {
  constructor(entity: string, id: string) {
    super(`${entity} not found: ${id}`, "NOT_FOUND", 404, { entity, id });
  }
}

/**
 * The server produced a response that its own contract does not describe (CON-03).
 *
 * A bug, not a client mistake, so 500 — but the envelope requires a `code`, so it cannot be a bare `ZodError`. Distinct from
 * `StorageError`, which is row-to-domain mapping in the adapters.
 */
export class ContractError extends DomainError {
  constructor(what: string, issues: string[]) {
    super(`${what} does not match its contract`, "CONTRACT_VIOLATION", 500, { issues });
  }
}

export class ValidationError extends DomainError {
  constructor(field: string, message: string) {
    super(`Validation failed for ${field}: ${message}`, "VALIDATION_ERROR", 400, {
      field,
      message,
    });
  }
}

/**
 * A navigation menu tree failed the shared navigation contract (RFC — Admin navigation menus as
 * content, 2026-12-28). Distinct from `VALIDATION_ERROR` so every writer and reader can identify
 * the fail-closed navigation failure.
 */
export class InvalidNavigationError extends DomainError {
  constructor(field: string, errors: string[]) {
    super(
      `Invalid navigation menu in '${field}': ${errors.join("; ") || "invalid navigation menu"}`,
      "INVALID_NAVIGATION",
      400,
      { field, errors },
    );
  }
}

export class UnauthorizedError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, "UNAUTHORIZED", 401, details);
  }
}

export class ConflictError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, "CONFLICT", 409, details);
  }
}

export class ServiceUnavailableError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, "SERVICE_UNAVAILABLE", 503, details);
  }
}

export class StorageError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, "STORAGE_ERROR", 500, details);
  }
}
