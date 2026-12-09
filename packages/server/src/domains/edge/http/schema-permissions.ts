import {
  allowProjectIdFallbackFromEnv,
  expandPermissionsFromKeys,
  permissionsForServiceRoles,
  resolveAuthContextFromVerifiedPayload,
  verticalPermissionsForRoleKeys,
} from "@noname/auth";
import type { Context } from "hono";
import type { ProjectAuthorizationsPort } from "../../../kernel/auth/project-authorizations";
import { zitadelIssuer } from "../../../kernel/runtime/zitadel-issuer";
import { zitadelProjectIdOrNull } from "../../../kernel/runtime/zitadel-project-id";
import { getAssertedIdentity, requireAuthenticatedUser } from "../../auth/http/middleware";

const NO_PERMISSIONS: ReadonlySet<string> = new Set<string>();

/**
 * Kernel permissions for an asserted role set, plus the vertical permissions those same role keys grant.
 *
 * The edge assertion carries **role keys**, not permissions. A vertical role (`commerce:operator`) is asserted
 * exactly like a staff role, so expanding only the kernel table drops every vertical surface the role authorises —
 * the admin shell's `orders` nav and `OrdersAdmin` panel are declared against `commerce:orders_view`. This is the
 * union the token path already builds (`verticalPermissions` below); the assertion path must use the same answer.
 */
export function permissionsForAssertedRolesWithVerticals(roles: readonly string[]): string[] {
  return [
    ...new Set<string>([
      ...permissionsForAssertedRoles(roles),
      ...verticalPermissionsForRoleKeys(roles),
    ]),
  ];
}

/**
 * Permissions for projecting a schema response (RFC decisions 1, 11, 13).
 *
 * Two sources, one answer:
 *
 * 1. **The edge assertion** (docs/2026-11-21/RFC-EDGE-IDENTITY-ASSERTION.md). The edge verified the token and
 *    signed the caller's role set, so the origin resolves permissions from asserted roles without needing the
 *    token at all. This is what lets the schema lane stop forwarding a bearer credential.
 * 2. **The verified token**, for requests that still carry one during rollout, or from an edge that predates the
 *    assertion. Identical resolver, so the document a session receives and the permission set the client believes
 *    it has cannot disagree whichever path is taken.
 *
 * Anonymous callers get an empty set on both paths — the storefront still renders because core components are
 * public (decision 20).
 *
 * Platform callers are special either way: aggregate and human platform tokens carry no project roles in the JWT,
 * so their roles are resolved from ZITADEL against the platform project — the same lookup
 * `requirePlatformOperator` performs. Without this the operator's own console would be projected away.
 */
export async function resolveSchemaPermissions(
  c: Context,
  orgId: string,
  /** Injected by the composition root: the edge domain does not import the auth adapter (SRV-C-08). */
  authorizations: Pick<ProjectAuthorizationsPort, "listProjectAuthorizations">,
): Promise<ReadonlySet<string>> {
  const platformOrg = process.env.PLATFORM_ORG_ID?.trim() || undefined;
  const platformProject = process.env.ZITADEL_PLATFORM_PROJECT_ID?.trim() || undefined;
  const isPlatformOrg = Boolean(platformOrg && platformOrg === orgId);
  const projectId = isPlatformOrg ? platformProject : (zitadelProjectIdOrNull() ?? undefined);

  const asserted = getAssertedIdentity(c);
  if (asserted) {
    // The edge asserts whatever role keys the token carried, which can be **staff** roles (`admin`, `editor`, …) or
    // **service** roles (`eval_runner`, agent roles). They live in two different tables, so both are expanded: mapping
    // an asserted staff role through the service table alone yields nothing, and the projection then drops every admin
    // panel for a perfectly authorized operator.
    const granted = new Set<string>(permissionsForAssertedRolesWithVerticals(asserted.roles));
    if (isPlatformOrg) {
      await addPlatformPermissions(
        granted,
        platformOrg,
        platformProject,
        asserted.sub ?? "",
        authorizations,
      );
    }
    return granted;
  }

  const auth = await requireAuthenticatedUser(c);
  if (auth instanceof Response) return NO_PERMISSIONS;

  const granted = new Set<string>();

  // Claims-based resolution: what a tenant user's JWT already carries. A platform machine token has no project roles in
  // the token, so this can legitimately come back empty — it must not abort the ZITADEL lookup below.
  try {
    const { permissions, verticalPermissions } = await resolveAuthContextFromVerifiedPayload(
      auth.userToken,
      auth.payload,
      {
        projectId,
        issuer: zitadelIssuer(),
        allowProjectIdFallback: allowProjectIdFallbackFromEnv(process.env),
      },
    );
    for (const permission of permissions) granted.add(permission);
    // A vertical's keys are projected exactly like core ones: the layout declares `OrdersAdmin` and the
    // `orders` nav item against `commerce:orders_view`, so the projection set must carry it (VER-03 item 7).
    for (const permission of verticalPermissions) granted.add(permission);
  } catch (error) {
    console.warn("[edge] schema claims resolution failed", {
      orgId,
      userId: auth.userId,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  if (isPlatformOrg) {
    // Prefer the verified token subject over the edge-forwarded header: the header is absent on public schema GETs,
    // while the payload is always the token we just verified.
    const subjectId =
      typeof auth.payload.sub === "string" && auth.payload.sub.trim()
        ? auth.payload.sub.trim()
        : auth.userId;
    await addPlatformPermissions(granted, platformOrg, platformProject, subjectId, authorizations);
  }

  return granted;
}

/**
 * Permissions for a set of role keys that may mix the role families.
 *
 * Staff roles (`admin`, `editor`, …) are expanded by the platform role table; service roles (`eval_runner`, agent
 * roles) by the service table; vertical roles (`commerce:viewer`) by the manifest seed. Expanding all three is what
 * keeps one resolver correct for a human operator, an aggregate caller and a role a vertical contributed — using only one
 * table silently grants that family nothing.
 */
export function permissionsForAssertedRoles(roles: Iterable<string>): string[] {
  const out = new Set<string>();
  for (const permission of expandPermissionsFromKeys(roles)) out.add(permission);
  for (const permission of permissionsForServiceRoles(roles)) out.add(permission);
  for (const permission of verticalPermissionsForRoleKeys(roles)) out.add(permission);
  return [...out];
}

async function addPlatformPermissions(
  granted: Set<string>,
  platformOrg: string | undefined,
  platformProject: string | undefined,
  subjectId: string,
  authorizations: Pick<ProjectAuthorizationsPort, "listProjectAuthorizations">,
): Promise<void> {
  if (!platformOrg || !platformProject) return;
  try {
    const rows = await authorizations.listProjectAuthorizations(platformOrg, platformProject);
    const roles = (rows.find((row) => row.user?.id === subjectId)?.roles ?? [])
      .map((role) => role.key?.trim())
      .filter((role): role is string => Boolean(role));
    for (const permission of permissionsForAssertedRoles(roles)) granted.add(permission);
  } catch (error) {
    console.warn("[edge] schema platform role lookup failed", {
      platformOrg,
      userId: subjectId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
