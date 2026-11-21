import {
  allowProjectIdFallbackFromEnv,
  permissionsForServiceRoles,
  resolveAuthContextFromVerifiedPayload,
} from "@noname/auth";
import type { Context } from "hono";
import { listProjectAuthorizations } from "../auth/adapters/zitadel/authorizations";
import { zitadelIssuer } from "../auth/adapters/zitadel/issuer";
import { zitadelProjectIdOrNull } from "../auth/adapters/zitadel/project-id";
import { getAssertedIdentity } from "../auth/edge-assertion";
import { requireAuthenticatedUser } from "../auth/guards";

const NO_PERMISSIONS: ReadonlySet<string> = new Set<string>();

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
 * Platform callers are special either way: machine and human platform tokens carry no project roles in the JWT,
 * so their roles are resolved from ZITADEL against the platform project — the same lookup
 * `requirePlatformOperator` performs. Without this the operator's own console would be projected away.
 */
export async function resolveSchemaPermissions(
  c: Context,
  orgId: string,
): Promise<ReadonlySet<string>> {
  const platformOrg = process.env.PLATFORM_ORG_ID?.trim() || undefined;
  const platformProject = process.env.ZITADEL_PLATFORM_PROJECT_ID?.trim() || undefined;
  const isPlatformOrg = Boolean(platformOrg && platformOrg === orgId);
  const projectId = isPlatformOrg ? platformProject : (zitadelProjectIdOrNull() ?? undefined);

  const asserted = getAssertedIdentity(c);
  if (asserted) {
    const granted = new Set<string>(permissionsForServiceRoles(asserted.roles));
    if (isPlatformOrg) {
      await addPlatformPermissions(granted, platformOrg, platformProject, asserted.sub ?? "");
    }
    return granted;
  }

  const auth = await requireAuthenticatedUser(c);
  if (auth instanceof Response) return NO_PERMISSIONS;

  const granted = new Set<string>();

  // Claims-based resolution: what a tenant user's JWT already carries. A platform machine token has no project roles in
  // the token, so this can legitimately come back empty — it must not abort the ZITADEL lookup below.
  try {
    const { permissions } = await resolveAuthContextFromVerifiedPayload(
      auth.userToken,
      auth.payload,
      {
        projectId,
        issuer: zitadelIssuer(),
        allowProjectIdFallback: allowProjectIdFallbackFromEnv(process.env),
      },
    );
    for (const permission of permissions) granted.add(permission);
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
    await addPlatformPermissions(granted, platformOrg, platformProject, subjectId);
  }

  return granted;
}

async function addPlatformPermissions(
  granted: Set<string>,
  platformOrg: string | undefined,
  platformProject: string | undefined,
  subjectId: string,
): Promise<void> {
  if (!platformOrg || !platformProject) return;
  try {
    const rows = await listProjectAuthorizations(platformOrg, platformProject);
    const roles = (rows.find((row) => row.user?.id === subjectId)?.roles ?? [])
      .map((role) => role.key?.trim())
      .filter((role): role is string => Boolean(role));
    for (const permission of permissionsForServiceRoles(roles)) granted.add(permission);
  } catch (error) {
    console.warn("[edge] schema platform role lookup failed", {
      platformOrg,
      userId: subjectId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
