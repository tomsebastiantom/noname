import { isPlatformRole, type PlatformRole, resolveRolesFromTokenPayload } from "@noname/auth";
import type { Context } from "hono";
import { requireAuthenticatedUser } from "../../../../kernel/auth/http/guards";
import { projectIdForActingOrg } from "../../../../kernel/auth/role-grants";
import { ValidationError } from "../../../../kernel/errors/domain-error";
import { zitadelIssuer } from "../../../../kernel/runtime/zitadel-issuer";
import { zitadelProjectIdOrNull } from "../../../../kernel/runtime/zitadel-project-id";
import { getOrgId } from "../../../../platform/org";
import { roleAssignmentRefusal } from "../../scope/role-assignment";

/** The caller's own platform roles — the input to every role-assignment decision below. */
async function assignerPlatformRoles(c: Context): Promise<PlatformRole[]> {
  const auth = await requireAuthenticatedUser(c);
  if (auth instanceof Response) return [];

  const actingOrgId = getOrgId(c);
  const payload = await resolveRolesFromTokenPayload(auth.userToken, auth.payload, {
    projectId: projectIdForActingOrg(actingOrgId, zitadelProjectIdOrNull() ?? undefined),
    actingOrgId,
    issuer: zitadelIssuer(),
  });
  return payload.filter(isPlatformRole);
}

export async function assertCanAssignRole(c: Context, targetRole: string): Promise<void> {
  const refusal = roleAssignmentRefusal(await assignerPlatformRoles(c), targetRole);
  if (refusal) throw new ValidationError("role", refusal);
}
