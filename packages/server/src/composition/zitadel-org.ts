import { ServiceUnavailableError } from "../kernel/errors/domain-error";
import { zitadelAdminPat } from "../kernel/runtime/zitadel-credentials";
import { zitadelIssuer } from "../kernel/runtime/zitadel-issuer";

/**
 * Deletes a tenant's ZITADEL org. Only purge calls this: revoking access (deactivate) is enough everywhere else, and
 * deleting an identity is irreversible.
 *
 * Extracted from `bootstrap.ts` (G3/L32 round 4): the signup composition earned its place there, and
 * `bootstrap-size.test.ts` is a ratchet — new composition is paid for by moving existing composition out, not by
 * raising the ceiling. This is the one function in the root that was already self-contained (two env reads, one
 * request, one typed failure), so it pays the debt without changing behaviour.
 */
export async function deleteZitadelOrg(orgId: string): Promise<void> {
  const pat = zitadelAdminPat();
  const issuer = zitadelIssuer();
  if (!pat)
    throw new ServiceUnavailableError("ZITADEL_ADMIN_PAT is required to purge a tenant org");
  const response = await fetch(`${issuer}/v2/organizations/${orgId}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${pat}` },
  });
  if (!response.ok && response.status !== 404) {
    throw new ServiceUnavailableError(`ZITADEL org delete failed (${response.status})`, {
      status: response.status,
    });
  }
}
