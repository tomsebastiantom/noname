import { createHash } from "node:crypto";

/**
 * The address hash the form domain stores (RFC-FORM-001 §7).
 *
 * Per-org salt: correlation within a tenant is possible, cross-tenant correlation is not, and the raw address is
 * never stored. It lives in its own module because both the submit capability and the upload-ticket capability
 * need it, and importing one capability module from the other to reach a helper would be a cycle.
 */
export function hashClientAddress(address: string | undefined, orgId: string): string | undefined {
  if (!address) return undefined;
  return createHash("sha256").update(`${orgId}:${address}`).digest("hex");
}
