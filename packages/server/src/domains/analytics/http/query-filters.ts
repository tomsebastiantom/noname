import type { Context } from "hono";
import { ValidationError } from "../../../kernel/errors/domain-error";

const MAX_QUERY_LIMIT = 500;

/**
 * A date from the request, or a 400.
 *
 * `new Date(raw)` produced `Invalid Date` for anything unparseable and that value travelled into the
 * query layer — the failure surfaced as a 500 (or a silently empty range) instead of a clear rejection.
 */
export function parseOptionalDate(raw: unknown, field: string): Date | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (typeof raw !== "string")
    throw new ValidationError(field, `${field} must be an ISO date string`);
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new ValidationError(field, `${field} must be a valid date`);
  }
  return parsed;
}

/** A row limit from the request: a positive integer, capped so a caller cannot ask for everything. */
export function parseLimit(raw: unknown, max = MAX_QUERY_LIMIT): number | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new ValidationError("limit", "limit must be a positive integer");
  }
  return Math.min(value, max);
}

export function dateRangeFromQuery(c: Context, now: Date = new Date()): { from?: Date; to?: Date } {
  const from = parseOptionalDate(c.req.query("from"), "from");
  const to = parseOptionalDate(c.req.query("to"), "to");
  if (from && to && from > to) {
    throw new ValidationError("from", "from must be before to");
  }
  if (to && to > now) {
    throw new ValidationError("to", "to must not be in the future");
  }
  return { from, to };
}
