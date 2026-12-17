import type { Context } from "hono";
import { error } from "../../../kernel/http/respond";

/**
 * The converted auth collections accept only the standard `limit` and `cursor` page knobs.
 * A legacy `offset`/`page` (or any unknown query) is a named 400 instead of being ignored while
 * the route silently returns page one.
 */
export function rejectUnknownAuthPageQuery(c: Context): Response | null {
  const unknown = Object.keys(c.req.query()).filter((key) => key !== "limit" && key !== "cursor");
  if (unknown.length === 0) return null;
  return error(
    c,
    `Unknown page query ${unknown.length === 1 ? "parameter" : "parameters"}: ${unknown.join(", ")}`,
    400,
    "BAD_REQUEST",
  );
}
