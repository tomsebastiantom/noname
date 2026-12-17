import type { Context } from "hono";
import { error } from "../../../kernel/http/respond";

/**
 * The converted auth collections accept only the standard `limit` and `cursor` page knobs.
 * A legacy `offset`/`page` (or any unknown query) is a named 400 instead of being ignored while
 * the route silently returns page one.
 */
export function rejectUnknownAuthPageQuery(
  c: Context,
  allowed: readonly string[] = [],
): Response | null {
  const accepted = new Set(["limit", "cursor", ...allowed]);
  const unknown = Object.keys(c.req.query()).filter((key) => !accepted.has(key));
  if (unknown.length === 0) return null;
  return error(
    c,
    `Unknown page query ${unknown.length === 1 ? "parameter" : "parameters"}: ${unknown.join(", ")}`,
    400,
    "BAD_REQUEST",
  );
}
