import { DomainError } from "../../kernel/errors/domain-error";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TRACE_ID_RE = /^[0-9a-f]{32}$/;
const SPAN_ID_RE = /^[0-9a-f]{16}$/;
const ZERO_TRACE_ID = "0".repeat(32);
const ZERO_SPAN_ID = "0".repeat(16);

export function traceError(
  code: string,
  message: string,
  details?: Record<string, unknown>,
  httpStatus: 400 | 409 | 502 = 400,
): DomainError {
  return new DomainError(message, code, httpStatus, details);
}

/** Org ids are opaque text in this repository; trim and bound them for the wide table. */
export function normalizeOrgId(value: unknown): string {
  if (typeof value !== "string") {
    throw traceError("TRACE_INVALID_ORG", "orgId must be a non-empty string");
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 128) {
    throw traceError("TRACE_INVALID_ORG", "orgId must be 1..128 non-whitespace characters");
  }
  return trimmed;
}

export function normalizeUuid(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw traceError("TRACE_INVALID_ID", `${field} must be a UUID`, { field });
  }
  const normalized = value.trim().toLowerCase();
  if (!UUID_RE.test(normalized)) {
    throw traceError("TRACE_INVALID_ID", `${field} must be a UUID`, { field });
  }
  return normalized;
}

export function normalizeTraceId(value: unknown): string {
  if (typeof value !== "string") {
    throw traceError("TRACE_INVALID_ID", "traceId must be a 32-character lowercase hex id", {
      field: "traceId",
    });
  }
  const normalized = value.trim().toLowerCase();
  if (!TRACE_ID_RE.test(normalized) || normalized === ZERO_TRACE_ID) {
    throw traceError("TRACE_INVALID_ID", "traceId must be a non-zero 32-character hex id", {
      field: "traceId",
    });
  }
  return normalized;
}

export function normalizeSpanId(value: unknown, field = "spanId"): string {
  if (typeof value !== "string") {
    throw traceError("TRACE_INVALID_ID", `${field} must be a 16-character lowercase hex id`, {
      field,
    });
  }
  const normalized = value.trim().toLowerCase();
  if (!SPAN_ID_RE.test(normalized) || normalized === ZERO_SPAN_ID) {
    throw traceError("TRACE_INVALID_ID", `${field} must be a non-zero 16-character hex id`, {
      field,
    });
  }
  return normalized;
}

/** Optional trimmed text with a bound; empty becomes null. */
export function optionalText(value: unknown, field: string, maxLength: number): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") {
    throw traceError("TRACE_INVALID_ATTRIBUTE", `${field} must be a string`, { field });
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLength) {
    throw traceError("TRACE_INVALID_ATTRIBUTE", `${field} exceeds ${maxLength} characters`, {
      field,
    });
  }
  return trimmed;
}

export function requiredText(value: unknown, field: string, maxLength: number): string {
  const normalized = optionalText(value, field, maxLength);
  if (!normalized) {
    throw traceError("TRACE_SPAN_FIELD_REQUIRED", `${field} is required`, { field });
  }
  return normalized;
}
