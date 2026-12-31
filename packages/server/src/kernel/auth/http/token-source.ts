/**
 * Access-token extraction from a request.
 *
 * Kept separate from `guards.ts` so `verified-token.ts` can import it without
 * creating a cycle (`guards` depends on `verified-token` for verification).
 */

import type { Context } from "hono";

export function bearerToken(c: Context): string | null {
  const auth = c.req.header("Authorization") ?? "";
  const match = auth.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || null;
}

/** Bearer header only. The raw `?access_token=` transport is gone; streams use short-lived tickets. */
export function resolveAccessToken(c: Context): string | null {
  return bearerToken(c);
}
