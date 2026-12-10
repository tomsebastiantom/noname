import type { Hono } from "hono";
import { ServiceUnavailableError } from "../../../../kernel/errors/domain-error";
import { notFound, ok } from "../../../../kernel/http/respond";
import { assertActingOrg } from "../../../../platform/acting-org";
import { parseBody } from "../../../../platform/parse-body";
import { resolveRouteOrgId } from "../../../../platform/site-id";
import { noteSwallowed } from "../../../../platform/swallowed";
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
    const requestedVisibility = body.avatarVisibility;
    const audit = requestedVisibility ? deps.audit : undefined;
    if (requestedVisibility && !audit) {
      throw new ServiceUnavailableError(
        "Refusing an avatar visibility change: the audit sink is not configured",
      );
    }
    const previousVisibility = requestedVisibility
      ? await identity.getAvatarVisibility(orgId)
      : null;

    const visibilityEvent = (nextVisibility: string) => ({
      orgId,
      action: "auth.avatar_visibility_changed",
      actorType: "user" as const,
      // A tenant-level setting names the tenant as the subject, so the row is not filed under the admin's own person.
      subjectType: "tenant",
      actorId: auth.userId,
      subjectId: orgId,
      metadata: {
        before: { avatarVisibility: previousVisibility },
        after: { avatarVisibility: nextVisibility },
      },
      idempotencyKey: `avatar:visibility:${orgId}:${previousVisibility}:${nextVisibility}`,
    });
    const atomicOutbox = requestedVisibility ? deps.auditOutbox : undefined;
    const next = await identity.updateConfig(
      orgId,
      body,
      atomicOutbox
        ? async (nextVisibility, executor) => {
            if (nextVisibility === previousVisibility) return;
            await atomicOutbox.enqueue(executor, {
              orgId,
              topic: "auth.audit",
              payload: visibilityEvent(nextVisibility),
            });
          }
        : undefined,
    );

    if (audit && requestedVisibility && previousVisibility !== next.avatarVisibility) {
      const event = visibilityEvent(next.avatarVisibility);
      const auditQueued = Boolean(atomicOutbox || deps.enqueueAudit);
      if (!atomicOutbox) await deps.enqueueAudit?.(event);
      try {
        await audit(event);
      } catch (cause) {
        // The policy change and its outbox row are committed; a direct-sink hiccup must not report the flip as failed.
        if (!auditQueued) throw cause;
        noteSwallowed("auth.avatar-visibility-audit-deferred", cause);
      }
    }

    return ok(c, next);
  });
}
