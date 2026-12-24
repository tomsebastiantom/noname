import type { Context } from "hono";

/**
 * Read an optional JSON action body.
 *
 * An empty body is `{}` (e.g. `POST .../enable` or `POST .../test` with no payload). Malformed JSON
 * is **not** silently treated as empty: `JSON.parse` raises a `SyntaxError`, which the app error
 * handler maps to a 400 `ValidationError` like every other malformed request body.
 */
export async function readOptionalJson(c: Context): Promise<unknown> {
  const text = await c.req.text();
  return text.trim() === "" ? {} : JSON.parse(text);
}
