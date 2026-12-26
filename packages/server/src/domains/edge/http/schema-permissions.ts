import {
  allowProjectIdFallbackFromEnv,
  expandPermissionsFromKeys,
  isPlatformRole,
  isVerticalRole,
  resolveAuthContextFromVerifiedPayload,
  verticalPermissionsForRoleKeys,
} from "@noname/auth";
import type { Context } from "hono";
import type { ProjectAuthorizationsPort } from "../../../kernel/auth/project-authorizations";
import {
  permissionsForOriginGrantRoles,
  projectIdForActingOrg,
  resolveOriginRoleGrants,
} from "../../../kernel/auth/role-grants";
import { zitadelIssuer } from "../../../kernel/runtime/zitadel-issuer";
import { zitadelProjectIdOrNull } from "../../../kernel/runtime/zitadel-project-id";
import { getAssertedIdentity, requireAuthenticatedUser } from "../../auth/http/middleware";

const NO_PERMISSIONS: ReadonlySet<string> = new Set<string>();

/**
 * Kernel permissions for an asserted role set, plus the vertical permissions those same role keys grant.
 *
 * The edge assertion carries **role keys**, not permissions. A vertical role (`commerce:operator`) is asserted
 * exactly like a staff role, so expanding only the kernel table drops every vertical surface the role authorises �
 * the admin shell's `orders` nav and `OrdersAdmin` panel are declared against `commerce:orders_view`. This is the
 * union the token path already builds (`verticalPermissions` below); the assertion path must use the same answer.
 *
 * Service role keys are deliberately **not** expanded here (D-004): the edge never asserts a service grant, and
 * the origin resolves service roles server-side through `resolveOriginRoleGrants`. A service key that did arrive
 * on the wire is therefore inert until ZITADEL confirms the grant.
 */
export function permissionsForAssertedRolesWithVerticals(roles: readonly string[]): string[] {
  return permissionsForAssertedRoles(roles);
}

/**
 * Permissions for projecting a schema response (RFC decisions 1, 11, 13).
 *
 * Two sources, one answer:
 *
 * 1. **The edge assertion** (docs/2026-11-21/RFC-EDGE-IDENTITY-ASSERTION.md). The edge verified the token,
 *    filtered its grants to the request's acting org (D-005) and signed the resulting role set, so the origin
 *    resolves permissions from asserted roles without needing the token at all.
 * 2. **The verified token**, for requests that still carry one during rollout, or from an edge that predates the
 *    assertion. The same org-aware resolver is used, so the document a session receives and the permission set
 *    the client believes it has cannot disagree whichever path is taken.
 *
 * A role-less subject � a ZITADEL service account, whose token carries no project roles � is resolved through
 * the origin-authoritative grant reader keyed `(acting org, subject, project)` (D-004). That read is the only
 * authority for service roles on either path; a lookup failure leaves the grant family empty (fail closed).
 *
 * Anonymous callers get an empty set on both paths � the storefront still renders because core components are
 * public (decision 20).
 */
export async function resolveSchemaPermissions(
  c: Context,
  orgId: string,
  /** Injected by the composition root: the edge domain does not import the auth adapter (SRV-C-08). */
  authorizations: Pick<ProjectAuthorizationsPort, "listProjectAuthorizations">,
): Promise<ReadonlySet<string>> {
  const platformOrg = process.env.PLATFORM_ORG_ID?.trim() || undefined;
  const isPlatformOrg = Boolean(platformOrg && platformOrg === orgId);
  const tenantProjectId = zitadelProjectIdOrNull() ?? undefined;
  const projectId = projectIdForActingOrg(orgId, tenantProjectId);

  const asserted = getAssertedIdentity(c);
  if (asserted) {
    // The assertion was minted for one acting org. If this route resolved a different org, the role set
    // is not evidence for it � fail closed instead of expanding a grant from the assertion's org (D-005).
    if (asserted.org !== orgId) return NO_PERMISSIONS;

    const granted = new Set<string>(permissionsForAssertedRoles(asserted.roles));
    const subjectId = asserted.sub?.trim() ?? "";
    // A role key the edge may assert (staff or declared vertical) makes this a role-bearing subject.
    const roleBearing = asserted.roles.some((key) => isPlatformRole(key) || isVerticalRole(key));
    if (isPlatformOrg) {
      await addOriginGrantPermissions(
        granted,
        authorizations,
        { orgId, projectId, subjectId, includeStaff: true },
        platformOrg,
      );
    } else if (!roleBearing && subjectId) {
      await addOriginGrantPermissions(
        granted,
        authorizations,
        { orgId, projectId, subjectId, includeStaff: false },
        platformOrg,
      );
    }
    return granted;
  }

  const auth = await requireAuthenticatedUser(c);
  if (auth instanceof Response) return NO_PERMISSIONS;

  const granted = new Set<string>();
  let claimPermissions = 0;
  let claimVerticalPermissions = 0;

  // Claims-based resolution: what a tenant user's JWT already carries, filtered to the acting org (D-005).
  // A platform machine token has no project roles in the token, so this can legitimately come back empty �
  // it must not abort the ZITADEL lookup below.
  try {
    const { permissions, verticalPermissions } = await resolveAuthContextFromVerifiedPayload(
      auth.userToken,
      auth.payload,
      {
        projectId,
        actingOrgId: orgId,
        issuer: zitadelIssuer(),
        allowProjectIdFallback: allowProjectIdFallbackFromEnv(process.env),
      },
    );
    for (const permission of permissions) {
      granted.add(permission);
      claimPermissions += 1;
    }
    // A vertical's keys are projected exactly like core ones: the layout declares `OrdersAdmin` and the
    // `orders` nav item against `commerce:orders_view`, so the projection set must carry it (VER-03 item 7).
    for (const permission of verticalPermissions) {
      granted.add(permission);
      claimVerticalPermissions += 1;
    }
  } catch (error) {
    console.warn("[edge] schema claims resolution failed", {
      orgId,
      userId: auth.userId,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  const subjectId =
    typeof auth.payload.sub === "string" && auth.payload.sub.trim()
      ? auth.payload.sub.trim()
      : auth.userId;
  const roleBearing = claimPermissions > 0 || claimVerticalPermissions > 0;

  if (isPlatformOrg || (!roleBearing && subjectId)) {
    await addOriginGrantPermissions(
      granted,
      authorizations,
      { orgId, projectId, subjectId, includeStaff: isPlatformOrg },
      platformOrg,
    );
  }

  return granted;
}

/**
 * Permissions for a set of role keys the edge may assert: staff roles (`admin`, `editor`, �) and the
 * declared vertical roles (`commerce:viewer`). Service roles are resolved at the origin, never expanded
 * from an asserted key (D-004).
 */
export function permissionsForAssertedRoles(roles: Iterable<string>): string[] {
  const out = new Set<string>();
  for (const permission of expandPermissionsFromKeys(roles)) out.add(permission);
  for (const permission of verticalPermissionsForRoleKeys(roles)) out.add(permission);
  return [...out];
}

async function addOriginGrantPermissions(
  granted: Set<string>,
  authorizations: Pick<ProjectAuthorizationsPort, "listProjectAuthorizations">,
  query: { orgId: string; projectId: string | undefined; subjectId: string; includeStaff: boolean },
  platformOrg: string | undefined,
): Promise<void> {
  if (!query.projectId || !query.subjectId) return;
  try {
    const roleKeys = await resolveOriginRoleGrants(authorizations, {
      orgId: query.orgId,
      projectId: query.projectId,
      subjectId: query.subjectId,
    });
    const expanded = permissionsForOriginGrantRoles(roleKeys, {
      includeStaff: query.includeStaff,
    });
    for (const permission of expanded.permissions) granted.add(permission);
    for (const permission of expanded.verticalPermissions) granted.add(permission);
  } catch (error) {
    console.warn("[edge] schema grant lookup failed", {
      orgId: query.orgId,
      platformOrg,
      projectId: query.projectId,
      userId: query.subjectId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
