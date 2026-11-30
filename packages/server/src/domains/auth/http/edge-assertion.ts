import type { EdgeAssertionClaims } from "@noname/auth";
import type { Context } from "hono";
import { ASSERTED_IDENTITY_KEY } from "../../../platform/edge-assertion";

/**
 * Context-bound helpers for the edge identity assertion. The verification and the key cache live in
 * `shared/edge-assertion.ts` (no Hono dependency); this module only reads the per-request value.
 */
/** The asserted identity attached to this request, if the edge provided a valid one. */
export function getAssertedIdentity(c: Context): EdgeAssertionClaims | null {
  return (c.get(ASSERTED_IDENTITY_KEY) as EdgeAssertionClaims | undefined) ?? null;
}
