import type { EdgeAssertionClaims } from "@noname/auth";
import type { Context } from "hono";
import { ASSERTED_IDENTITY_KEY } from "../edge-assertion";

/**
 * Context-bound helpers for the edge identity assertion. The verification and the key cache live in
 * `auth/edge-assertion.ts` (no Hono dependency); this module only reads the per-request value.
 */
export * from "../edge-assertion";

/** The asserted identity attached to this request, if the edge provided a valid one. */
export function getAssertedIdentity(c: Context): EdgeAssertionClaims | null {
  return (c.get(ASSERTED_IDENTITY_KEY) as EdgeAssertionClaims | undefined) ?? null;
}
