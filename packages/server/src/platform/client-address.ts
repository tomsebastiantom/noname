import { createHash } from "node:crypto";

/**
 * The per-tenant client-address hash used for admission counters and stored form metadata.
 *
 * The raw address is never used as a bucket key or stored: a per-org salt makes correlation within a tenant possible
 * (the operator can see "the same client") while cross-tenant correlation is not. It lives in `platform/` because two
 * domains need the one rule — forms already used it, and H1's anonymous avatar limiter must not copy a second hash.
 */
export function hashClientAddress(address: string | undefined, orgId: string): string | undefined {
  if (!address) return undefined;
  return createHash("sha256").update(`${orgId}:${address}`).digest("hex");
}
