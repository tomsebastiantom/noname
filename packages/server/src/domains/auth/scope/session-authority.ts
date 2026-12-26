import {
  allowProjectIdFallbackFromEnv,
  primaryTeamRole,
  resolveAuthContextFromVerifiedPayload,
} from "@noname/auth";
import { projectIdForActingOrg } from "../../../kernel/auth/role-grants";
import { zitadelIssuer } from "../../../kernel/runtime/zitadel-issuer";
import { zitadelProjectIdOrNull } from "../../../kernel/runtime/zitadel-project-id";
import type { SessionAuthority } from "../ports";

/**
 * The permission projection: which roles a verified token carries and what they expand to.
 *
 * It used to live inline in the `/session` route, which meant the HTTP layer — not the domain — decided what a
 * caller's authority is. Projection is an authorization concern (SRV-ID-05), so the route now asks the
 * authorization service for it and merges the result with the identity facts.
 */
export function createSessionAuthorityOps() {
  return {
    async projectSessionAuthority(input: {
      userToken: string;
      payload: Record<string, unknown>;
      /** The org the request is acting for; roles grants for another org are filtered out (D-005). */
      orgId: string;
    }): Promise<SessionAuthority> {
      const projectId = projectIdForActingOrg(input.orgId, zitadelProjectIdOrNull() ?? undefined);
      const { roles, permissions, verticalPermissions } =
        await resolveAuthContextFromVerifiedPayload(input.userToken, input.payload, {
          projectId,
          actingOrgId: input.orgId,
          issuer: zitadelIssuer(),
          allowProjectIdFallback: allowProjectIdFallbackFromEnv(process.env),
        });

      const teamRole = primaryTeamRole(roles);
      return {
        roles,
        // One flat list for the session consumer so a vertical key such as `commerce:orders_view` survives the
        // client's own projection (VER-03 item 7).
        permissions: [...permissions, ...verticalPermissions],
        // `teamRole` means a **staff** role (the DTO enum is staff-only). `primaryTeamRole` also names the
        // storefront-only `customer`, which must not reach the wire: a shopper-role token would make `/session`
        // fail to parse and the account page would have no identity. A customer is "no staff role", i.e. `null`.
        teamRole: teamRole === "customer" ? null : teamRole,
      };
    },
  };
}
