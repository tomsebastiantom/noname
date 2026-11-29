import type { Context } from "hono";
import { verifyTokenPayload } from "../verified-token";
import { resolveAccessToken } from "./token-source";

export { verifyTokenPayload } from "../verified-token";

declare module "hono" {
  interface ContextVariableMap {
    verifiedTokenPayload: Record<string, unknown> | null;
    verifiedTokenSource: string;
  }
}

/**
 * Verify a token and return its payload, or `null` when unauthenticated, caching the result on the
 * request context so one request verifies at most once. `tokenOverride` lets callers verify an
 * explicitly supplied credential (e.g. a stream ticket's `?access_token=`).
 */
export async function verifiedTokenPayload(
  c: Context,
  tokenOverride?: string,
): Promise<Record<string, unknown> | null> {
  const token = tokenOverride ?? resolveAccessToken(c);
  if (!token) return null;

  if (c.get("verifiedTokenSource") === token) {
    return c.get("verifiedTokenPayload") ?? null;
  }

  const payload = await verifyTokenPayload(token);

  c.set("verifiedTokenSource", token);
  c.set("verifiedTokenPayload", payload);
  return payload;
}

/** Verified `sub`, or `null`. */
export async function verifiedUserId(c: Context, tokenOverride?: string): Promise<string | null> {
  const payload = await verifiedTokenPayload(c, tokenOverride);
  const sub = payload?.sub;
  return typeof sub === "string" && sub.trim() ? sub.trim() : null;
}
