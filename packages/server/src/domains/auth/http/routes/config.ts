import { randomUUID } from "node:crypto";
import type { Hono } from "hono";
import { AUDIT_ACTIONS } from "../../../../kernel/audit/actions";
import { ServiceUnavailableError } from "../../../../kernel/errors/domain-error";
import { notFound, ok } from "../../../../kernel/http/respond";
import { assertActingOrg } from "../../../../platform/acting-org";
import { parseBody } from "../../../../platform/parse-body";
import { resolveRouteOrgId } from "../../../../platform/site-id";
import { type IdentityRouteDeps, requireAuthManage } from "./deps";
import { authConfigUpdateSchema } from "./schemas";

/**
 * The login configuration and auth policy (ADR `tenant auth`).
 *
 * The write is admin-only (`auth:manage`), which is also why the avatar visibility toggle (L60, RFC D13) lives here: it
 * is a tenant-wide privacy decision, not a profile preference. A visibility change is audited with actor, tenant and the
 * before/after policy — and refused when no audit sink is configured, on the same rule every lifecycle write follows.
 */
export function registerAuthConfigRoutes(routes: Hono, deps: IdentityRouteDeps): void {
  const { identity, tenantSettings } = deps;

  routes.get("/:orgId/config", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    return ok(c, await identity.getConfig(orgId));
  });

  routes.put("/:orgId/config", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireAuthManage(c);
    if (auth instanceof Response) return auth;

    const body = parseBody(
      authConfigUpdateSchema.safeParse(await c.req.json()),
      "auth config payload",
    );

    // A visibility change is a tenant privacy decision: it must be auditable, and the row must say what changed from
    // what. Read the current policy fresh (the settings read is cached) before the write, not after it.
    const requestId = String(c.get("requestId") ?? randomUUID());
    const requestedVisibility = body.avatarVisibility;
    const auditWriter = requestedVisibility ? deps.auditWriter : undefined;
    if (requestedVisibility && !auditWriter) {
      throw new ServiceUnavailableError(
        "Refusing an avatar visibility change: the transactional audit writer is not configured",
      );
    }
    const previousVisibility = requestedVisibility
      ? await identity.getAvatarVisibility(orgId)
      : null;

    const visibilityEvent = (nextVisibility: string) => ({
      orgId,
      action: AUDIT_ACTIONS.avatarVisibilityChanged,
      actor: { type: "user" as const, id: auth.userId },
      // A tenant-level setting names the tenant as the subject, so the row is not filed under the admin's own person.
      subject: { type: "tenant", id: orgId },
      before: { avatarVisibility: previousVisibility },
      after: { avatarVisibility: nextVisibility },
      idempotencyKey: `avatar:visibility:${orgId}:${previousVisibility}:${nextVisibility}:${requestId}`,
    });
    const next = await identity.updateConfig(
      orgId,
      body,
      auditWriter
        ? async (nextVisibility, executor) => {
            if (nextVisibility === previousVisibility) return;
            await auditWriter.auditInTransaction(executor, visibilityEvent(nextVisibility));
          }
        : undefined,
    );

    return ok(c, next);
  });
}
