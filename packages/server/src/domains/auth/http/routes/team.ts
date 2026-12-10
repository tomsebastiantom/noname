import type { PermissionKey } from "@noname/auth";
import { teamRouteTable } from "@noname/contracts";
import type { Context, Hono } from "hono";
import {
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
} from "../../../../kernel/errors/domain-error";
import { created, notFound, ok } from "../../../../kernel/http/respond";
import { assertActingOrg } from "../../../../platform/acting-org";
import { parseBody } from "../../../../platform/parse-body";
import { resolveRouteOrgId } from "../../../../platform/site-id";
import type { TeamUser } from "../../ports";
import {
  lastAdminRefusal,
  USER_STATE_ACTIVE,
  USER_STATE_INACTIVE,
  withOrgAdminLock,
} from "../../scope/last-admin";
import { lifecycleTargetRefusal } from "../../scope/role-assignment";
import { type IdentityRouteDeps, requireScopeOrAuthManage } from "./deps";
import { assertCanAssignRole } from "./role-guards";
import { staffInviteSchema, teamProfileUpdateSchema, teamRoleUpdateSchema } from "./schemas";

/**
 * Team membership and user lifecycle (L57).
 *
 * The five lifecycle actions are not one action with a flag: deactivation blocks sign-in and keeps everything,
 * removing the staff role keeps the account and the storefront, the two resets replace credentials, and the profile
 * edit changes the IdP name. Each therefore has its own route, its own authority check and its own audit action.
 *
 * Two guards sit in front of every lifecycle write, and both are server-side (a disabled control is an affordance,
 * not a check):
 *  - **access-manager cap** — may act on every staff member except an admin (`lifecycleTargetRefusal`);
 *  - **last-admin** — may not take active admins from 1 to 0 (`lastAdminRefusal`), with the read-check-write
 *    sequence serialized per org so two admins cannot demote each other concurrently.
 *
 * Every action is audited with actor, target and before/after through the existing audit port. If the sink is not
 * configured the action is refused *before* it is applied: an unaudited lifecycle change is not shipped as a silent
 * one.
 */

/** The injected audit sink, non-optional: a lifecycle route refuses to run without one. */
type AuditSink = NonNullable<IdentityRouteDeps["audit"]>;

/** What the actor and the acting org are, once the route has passed its guards. */
type LifecycleScope = {
  orgId: string;
  targetUserId: string;
  actor: { userId: string; permissions: PermissionKey[] };
  audit: AuditSink;
};

function requireAuditSink(deps: IdentityRouteDeps): AuditSink {
  if (!deps.audit) {
    throw new ServiceUnavailableError(
      "Refusing a user lifecycle change: the audit sink is not configured",
    );
  }
  return deps.audit;
}

/**
 * The route preamble every lifecycle action shares: resolve the org from the path, refuse a cross-tenant caller,
 * require `scope:manage` or `auth:manage`, and require an audit sink. Returns a response when a guard refuses.
 */
async function requireLifecycleScope(
  c: Context,
  deps: IdentityRouteDeps,
): Promise<LifecycleScope | Response> {
  const siteId = c.req.param("orgId");
  if (!siteId) return notFound(c);
  const orgId = await resolveRouteOrgId(deps.tenantSettings, siteId);
  if (!orgId) return notFound(c);

  const crossTenant = assertActingOrg(c, orgId);
  if (crossTenant) return crossTenant;

  const actor = await requireScopeOrAuthManage(c);
  if (actor instanceof Response) return actor;

  const targetUserId = c.req.param("userId");
  if (!targetUserId) return notFound(c);

  return {
    orgId,
    targetUserId,
    actor,
    audit: requireAuditSink(deps),
  };
}

/** A lifecycle action targets a team member; an id with no staff role is not one. */
function requireTeamTarget(roster: readonly TeamUser[], userId: string): TeamUser {
  const target = roster.find((entry) => entry.userId === userId);
  if (!target) throw new NotFoundError("user", userId);
  return target;
}

/** The access-manager cap: only a store admin may act on a store admin's account. */
function assertCanManageTarget(permissions: Iterable<PermissionKey>, target: TeamUser): void {
  const refusal = lifecycleTargetRefusal(permissions, target.role);
  if (refusal) throw new ValidationError("user", refusal);
}

/**
 * One audit row per lifecycle action: who acted, on whom, and the facts before/after.
 *
 * `targetEmail` is copied into the row because the user it names may later be deleted in the IdP, at which point the
 * id alone no longer resolves to a person.
 */
async function recordLifecycle(
  audit: AuditSink,
  input: {
    orgId: string;
    action: string;
    actorId: string;
    target: { userId: string; email: string };
    before: Record<string, unknown>;
    after: Record<string, unknown>;
  },
): Promise<void> {
  await audit({
    orgId: input.orgId,
    action: input.action,
    actorId: input.actorId,
    subjectId: input.target.userId,
    metadata: {
      targetEmail: input.target.email,
      before: input.before,
      after: input.after,
    },
  });
}

export function registerAuthTeamRoutes(routes: Hono, deps: IdentityRouteDeps): void {
  const { identity, tenantSettings } = deps;

  routes.get("/:orgId/users", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;

    return ok(c, await identity.listTeamUsers(orgId));
  });

  routes.post("/:orgId/users/invite", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;

    const body = parseBody(staffInviteSchema.safeParse(await c.req.json()), "invite payload");
    await assertCanAssignRole(c, body.role);
    return created(c, await identity.inviteTeamUser(orgId, body));
  });

  routes.put("/:orgId/users/:userId/role", async (c) => {
    const scope = await requireLifecycleScope(c, deps);
    if (scope instanceof Response) return scope;
    const { orgId, targetUserId, actor, audit } = scope;

    const body = parseBody(teamRoleUpdateSchema.safeParse(await c.req.json()), "role payload");
    // Unchanged rule: which *role* this caller may hand out (admin only for admin; access manager capped).
    await assertCanAssignRole(c, body.role);

    await withOrgAdminLock(orgId, async () => {
      const roster = await identity.listTeamUsers(orgId);
      // A role can be granted to a user who is not staff yet (their first role); the person-level guards only apply
      // when there is a current staff role to examine.
      const target = roster.find((entry) => entry.userId === targetUserId) ?? null;
      if (target) {
        assertCanManageTarget(actor.permissions, target);
        const refusal = lastAdminRefusal({
          roster,
          targetUserId,
          action: "change_role",
          nextRole: body.role,
        });
        if (refusal) throw new ValidationError("user", refusal);
      }

      await identity.updateTeamUserRole(orgId, targetUserId, body.role);
      await recordLifecycle(audit, {
        orgId,
        action: "auth.user.role_changed",
        actorId: actor.userId,
        target: { userId: targetUserId, email: target?.email ?? "" },
        before: { state: target?.state ?? null, role: target?.role ?? null },
        after: { state: target?.state ?? null, role: body.role },
      });
    });

    return ok(c, teamRouteTable.updateRole.response.parse({ ok: true }));
  });

  routes.post("/:orgId/users/:userId/deactivate", async (c) => {
    const scope = await requireLifecycleScope(c, deps);
    if (scope instanceof Response) return scope;
    const { orgId, targetUserId, actor, audit } = scope;

    await withOrgAdminLock(orgId, async () => {
      const roster = await identity.listTeamUsers(orgId);
      const target = requireTeamTarget(roster, targetUserId);
      assertCanManageTarget(actor.permissions, target);
      const refusal = lastAdminRefusal({ roster, targetUserId, action: "deactivate" });
      if (refusal) throw new ValidationError("user", refusal);

      await identity.deactivateUser(orgId, targetUserId);
      await recordLifecycle(audit, {
        orgId,
        action: "auth.user.deactivated",
        actorId: actor.userId,
        target,
        before: { state: target.state, role: target.role },
        after: { state: USER_STATE_INACTIVE, role: target.role },
      });
    });

    return ok(c, teamRouteTable.deactivate.response.parse({ ok: true }));
  });

  routes.post("/:orgId/users/:userId/reactivate", async (c) => {
    const scope = await requireLifecycleScope(c, deps);
    if (scope instanceof Response) return scope;
    const { orgId, targetUserId, actor, audit } = scope;

    await withOrgAdminLock(orgId, async () => {
      const roster = await identity.listTeamUsers(orgId);
      const target = requireTeamTarget(roster, targetUserId);
      assertCanManageTarget(actor.permissions, target);

      await identity.reactivateUser(orgId, targetUserId);
      await recordLifecycle(audit, {
        orgId,
        action: "auth.user.reactivated",
        actorId: actor.userId,
        target,
        before: { state: target.state, role: target.role },
        after: { state: USER_STATE_ACTIVE, role: target.role },
      });
    });

    return ok(c, teamRouteTable.reactivate.response.parse({ ok: true }));
  });

  routes.delete("/:orgId/users/:userId/role", async (c) => {
    const scope = await requireLifecycleScope(c, deps);
    if (scope instanceof Response) return scope;
    const { orgId, targetUserId, actor, audit } = scope;

    await withOrgAdminLock(orgId, async () => {
      const roster = await identity.listTeamUsers(orgId);
      const target = requireTeamTarget(roster, targetUserId);
      assertCanManageTarget(actor.permissions, target);
      const refusal = lastAdminRefusal({ roster, targetUserId, action: "remove_role" });
      if (refusal) throw new ValidationError("user", refusal);

      await identity.removeStaffRole(orgId, targetUserId);
      await recordLifecycle(audit, {
        orgId,
        action: "auth.user.staff_role_removed",
        actorId: actor.userId,
        target,
        before: { state: target.state, role: target.role },
        after: { state: target.state, role: null },
      });
    });

    return ok(c, teamRouteTable.removeRole.response.parse({ ok: true }));
  });

  routes.post("/:orgId/users/:userId/mfa/reset", async (c) => {
    const scope = await requireLifecycleScope(c, deps);
    if (scope instanceof Response) return scope;
    const { orgId, targetUserId, actor, audit } = scope;

    let removed = false;
    await withOrgAdminLock(orgId, async () => {
      const roster = await identity.listTeamUsers(orgId);
      const target = requireTeamTarget(roster, targetUserId);
      assertCanManageTarget(actor.permissions, target);

      ({ removed } = await identity.resetMfa(orgId, targetUserId));
      await recordLifecycle(audit, {
        orgId,
        action: "auth.user.mfa_reset",
        actorId: actor.userId,
        target,
        before: { state: target.state, role: target.role, mfaEnrolled: target.mfaEnrolled },
        after: { mfaEnrolled: false, removed },
      });
    });

    return ok(c, teamRouteTable.resetMfa.response.parse({ ok: true, removed }));
  });

  routes.post("/:orgId/users/:userId/password-reset", async (c) => {
    const scope = await requireLifecycleScope(c, deps);
    if (scope instanceof Response) return scope;
    const { orgId, targetUserId, actor, audit } = scope;

    await withOrgAdminLock(orgId, async () => {
      const roster = await identity.listTeamUsers(orgId);
      const target = requireTeamTarget(roster, targetUserId);
      assertCanManageTarget(actor.permissions, target);

      // Reuses the existing request path (auth config gate, slug, ZITADEL reset link) rather than a second sender.
      await identity.requestPasswordReset({ orgId, email: target.email });
      await recordLifecycle(audit, {
        orgId,
        action: "auth.user.password_reset_requested",
        actorId: actor.userId,
        target,
        before: { state: target.state, role: target.role },
        after: { state: target.state, role: target.role, passwordResetEmailRequested: true },
      });
    });

    return ok(c, teamRouteTable.passwordReset.response.parse({ ok: true }));
  });

  routes.patch("/:orgId/users/:userId/profile", async (c) => {
    const scope = await requireLifecycleScope(c, deps);
    if (scope instanceof Response) return scope;
    const { orgId, targetUserId, actor, audit } = scope;

    const body = parseBody(
      teamProfileUpdateSchema.safeParse(await c.req.json()),
      "profile payload",
    );

    await withOrgAdminLock(orgId, async () => {
      const roster = await identity.listTeamUsers(orgId);
      const target = requireTeamTarget(roster, targetUserId);
      assertCanManageTarget(actor.permissions, target);

      await identity.updateProfile(orgId, targetUserId, { displayName: body.displayName });
      await recordLifecycle(audit, {
        orgId,
        action: "auth.user.profile_updated",
        actorId: actor.userId,
        target,
        before: { displayName: target.displayName },
        after: { displayName: body.displayName },
      });
    });

    return ok(c, teamRouteTable.updateProfile.response.parse({ ok: true }));
  });
}
