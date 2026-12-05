import type { Context } from "hono";

/**
 * The origin a request was **publicly** served under, as `scheme://host[:port]`.
 *
 * An edge request reaches the origin with the public identity in `x-forwarded-host` / `x-forwarded-proto`; a direct
 * call falls back to the request URL. Using `new URL(c.req.url).origin` instead is the defect this helper exists to
 * prevent: behind the edge that URL is the internal address (`http://api:3100`), so every link built from it — a share
 * URL, an embed snippet, a QR payload — would point at a host no visitor can reach, and a dev stack that bypasses the
 * edge hides it.
 *
 * Forwarded headers are trusted because `orgMiddleware` runs first and rejects a production request that did not
 * arrive through the edge, so a caller cannot choose the origin a check compares against. This module is the single
 * reader of that contract (the MCP transport compares its `Origin` against it).
 */
export function requestOrigin(c: Context): string | null {
  const url = new URL(c.req.url);
  const forwardedHost = c.req.header("x-forwarded-host")?.split(",")[0]?.trim().toLowerCase();
  const forwardedProto = c.req.header("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  const host =
    forwardedHost || c.req.header("host")?.trim().toLowerCase() || url.host.toLowerCase();
  if (!host) return null;
  const proto = forwardedProto || url.protocol.replace(":", "").toLowerCase();
  return `${proto}://${host}`;
}

/**
 * `requestOrigin` with a last-resort fallback to the request URL's own origin.
 *
 * Callers that compose a URL a person will click need a string; the fallback preserves the old behaviour only when the
 * forwarded headers and `Host` are both absent, which is not a request a proxy produces.
 */
export function publicOrigin(c: Context): string {
  return requestOrigin(c) ?? new URL(c.req.url).origin;
}
