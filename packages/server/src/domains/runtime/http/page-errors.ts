import type { Context } from "hono";
import { DomainError } from "../../../kernel/errors/domain-error";
import { error } from "../../../kernel/http/respond";

/** Keep the shared named page errors (`INVALID_PAGE_LIMIT` / `INVALID_CURSOR`) on the wire. */
export function runtimePageError(c: Context, cause: unknown): Response {
  if (cause instanceof DomainError) {
    return c.json(
      { error: cause.message, code: cause.code, details: cause.details },
      cause.httpStatus,
    );
  }
  throw cause;
}

/** Standard pages accept only `limit` and `cursor`; legacy `offset`/`page` are a bad request. */
export function rejectUnknownPageQuery(c: Context): Response | null {
  const unknown = Object.keys(c.req.query()).filter((key) => key !== "limit" && key !== "cursor");
  if (unknown.length === 0) return null;
  return error(
    c,
    `Unknown page query ${unknown.length === 1 ? "parameter" : "parameters"}: ${unknown.join(", ")}`,
    400,
    "BAD_REQUEST",
  );
}
