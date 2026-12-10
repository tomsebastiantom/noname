import type { PermissionKey } from "@noname/auth";
import { teamRouteTable } from "@noname/contracts";
import type { Context, Hono } from "hono";
import { requireAuthenticatedUser } from "../../../../kernel/auth/http/guards";
import {
  ConflictError,
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
} from "../../../../kernel/errors/domain-error";
import { created, notFound, ok } from "../../../../kernel/http/respond";
import { assertActingOrg } from "../../../../platform/acting-org";
import { parseBody } from "../../../../platform/parse-body";
import { resolveRouteOrgId } from "../../../../platform/site-id";
import type { TeamUser } from "../../ports";
import { lastAdminRefusal, USER_STATE_ACTIVE, USER_STATE_INACTIVE } from "../../scope/last-admin";
import { lifecycleTargetRefusal } from "../../scope/role-assignment";
import { type IdentityRouteDeps, type OrgLock, requireScopeOrAuthManage } from "./deps";
import { assertCanAssignRole } from "./role-guards";
import { staffInviteSchema, teamProfileUpdateSchema, teamRoleUpdateSchema } from "./schemas";

/**
 * Team membership and user lifecycle (L57).
 *
 * The five lifecycle actions are not one action with a flag: deactivation blocks sign-in and keeps everything,
 * removing the staff role keeps the account and the storefront, the two resets replace credentials, and the profile
 * edit changes the IdP name. Each therefore has its own route, its own authority check and its own audit action.
 *
 * Three guards sit in front of every lifecycle write, and all are server-side (a disabled control is an affordance,
 * not a check):
 *  - **access-manager cap** — may act on every staff member except an admin (`lifecycleTargetRefusal`);
 *  - **state guard** — deactivating an inactive user (or reactivating an active one) is a typed 409, not a provider
 *    503 from ZITADEL's "already in that state" error;
 *  - **last-admin** — may not take active admins from 1 to 0 (`lastAdminRefusal`), with the roster read → check →
 *    write sequence inside the injected per-org lock so two API replicas cannot demote each other to zero.
 *
 * Every action is audited with actor, target and before/after through the existing audit port, *after* the lock is
 * released: the audit sink writes through the evidence chain, which takes its own per-org lock, and holding our
 * database connection while it does so would couple two unrelated serializations. If the sink is not configured the
 * action is refused before it is applied.
 */

/** The injected audit sink, non-optional: a lifecycle route refuses to run without one. */
type AuditSink = NonNullable<IdentityRouteDeps["audit"]>;

/** What the actor and the acting org are, once the route has passed its guards. */
type LifecycleScope = {
  orgId: string;
  targetUserId: string;
  actor: { userId: string; permissions: PermissionKey[] };
  audit: AuditSink;
  withOrgLock: OrgLock;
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
 * require `scope:manage` or `auth:manage`, require an audit sink, and take the org's cross-replica lock.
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
    withOrgLock: deps.withOrgLock,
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
 * `actorType`/`subjectType` name a human acting on a human, so `evidence.listAudit(org, "user", id)` finds the row;
 * the sink's defaults (`service`/`platform.token`) belong to token issuance, not to this. `targetEmail` is copied in
 * when the target is in the roster, because the user it names may later be deleted in the IdP and the id alone would
 * no longer resolve to a person.
 *
 * `before` is optional: the self-service profile route does not read the IdP first (it must work for a customer who
 * is not in the staff roster), so it records only the new value rather than fabricating a previous one.
 */
async function recordLifecycle(
  audit: AuditSink,
  input: {
    orgId: string;
    action: string;
    actorId: string;
    target: { userId: string; email?: string };
    before?: Record<string, unknown>;
    after?: Record<string, unknown>;
    extra?: Record<string, unknown>;
  },
): Promise<void> {
  await audit({
    orgId: input.orgId,
    action: input.action,
    actorType: "user",
    subjectType: "user",
    actorId: input.actorId,
    subjectId: input.target.userId,
    metadata: {
      ...(input.extra ?? {}),
      ...(input.target.email ? { targetEmail: input.target.email } : {}),
      ...(input.before ? { before: input.before } : {}),
      ...(input.after ? { after: input.after } : {}),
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
    const { orgId, targetUserId, actor, audit, withOrgLock } = scope;

    const body = parseBody(teamRoleUpdateSchema.safeParse(await c.req.json()), "role payload");
    // Unchanged rule: which *role* this caller may hand out (admin only for admin; access manager capped).
    await assertCanAssignRole(c, body.role);

    const target = await withOrgLock(orgId, async () => {
      const roster = await identity.listTeamUsers(orgId);
      // A role can be granted to a user who is not staff yet (their first role); the person-level guards only apply
      // when there is a current staff role to examine.
      const current = roster.find((entry) => entry.userId === targetUserId) ?? null;
      if (current) {
        assertCanManageTarget(actor.permissions, current);
        const refusal = lastAdminRefusal({
          roster,
          targetUserId,
          action: "change_role",
          nextRole: body.role,
        });
        if (refusal) throw new ValidationError("user", refusal);
      }

      await identity.updateTeamUserRole(orgId, targetUserId, body.role);
      return current;
    });

    await recordLifecycle(audit, {
      orgId,
      action: "auth.user.role_changed",
      actorId: actor.userId,
      target: target ? { userId: targetUserId, email: target.email } : { userId: targetUserId },
      before: { state: target?.state ?? null, role: target?.role ?? null },
      after: { state: target?.state ?? null, role: body.role },
    });

    return ok(c, teamRouteTable.updateRole.response.parse({ ok: true }));
  });

  routes.post("/:orgId/users/:userId/deactivate", async (c) => {
    const scope = await requireLifecycleScope(c, deps);
    if (scope instanceof Response) return scope;
    const { orgId, targetUserId, actor, audit, withOrgLock } = scope;

    const target = await withOrgLock(orgId, async () => {
      const roster = await identity.listTeamUsers(orgId);
      const current = requireTeamTarget(roster, targetUserId);
      assertCanManageTarget(actor.permissions, current);
      if (current.state === USER_STATE_INACTIVE) {
        // ZITADEL refuses "already deactivated" as a provider error; a double-click must not become a 503.
        throw new ConflictError("User is already deactivated", { userId: targetUserId });
      }
      // Only an active account can be deactivated. INITIAL (invited), LOCKED and SUSPENDED are different states the
      // product has no transition for; asking ZITADEL anyway turns a typed 409 into a provider 503 and can audit a
      // change that never happened.
      if (current.state !== USER_STATE_ACTIVE) {
        throw new ConflictError(`User is not active (${current.state})`, {
          userId: targetUserId,
          state: current.state,
        });
      }
      const refusal = lastAdminRefusal({ roster, targetUserId, action: "deactivate" });
      if (refusal) throw new ValidationError("user", refusal);

      await identity.deactivateUser(orgId, targetUserId);
      return current;
    });

    await recordLifecycle(audit, {
      orgId,
      action: "auth.user.deactivated",
      actorId: actor.userId,
      target,
      before: { state: target.state, role: target.role },
      after: { state: USER_STATE_INACTIVE, role: target.role },
    });

    return ok(c, teamRouteTable.deactivate.response.parse({ ok: true }));
  });

  routes.post("/:orgId/users/:userId/reactivate", async (c) => {
    const scope = await requireLifecycleScope(c, deps);
    if (scope instanceof Response) return scope;
    const { orgId, targetUserId, actor, audit, withOrgLock } = scope;

    const target = await withOrgLock(orgId, async () => {
      const roster = await identity.listTeamUsers(orgId);
      const current = requireTeamTarget(roster, targetUserId);
      assertCanManageTarget(actor.permissions, current);
      if (current.state === USER_STATE_ACTIVE) {
        throw new ConflictError("User is already active", { userId: targetUserId });
      }
      // Reactivation is the inverse of deactivation only: an invite that was never accepted (INITIAL), a lockout or a
      // suspension is not a deactivation, and ZITADEL would reject the call as a provider error.
      if (current.state !== USER_STATE_INACTIVE) {
        throw new ConflictError(`User is not inactive (${current.state})`, {
          userId: targetUserId,
          state: current.state,
        });
      }

      await identity.reactivateUser(orgId, targetUserId);
      return current;
    });

    await recordLifecycle(audit, {
      orgId,
      action: "auth.user.reactivated",
      actorId: actor.userId,
      target,
      before: { state: target.state, role: target.role },
      after: { state: USER_STATE_ACTIVE, role: target.role },
    });

    return ok(c, teamRouteTable.reactivate.response.parse({ ok: true }));
  });

  routes.delete("/:orgId/users/:userId/role", async (c) => {
    const scope = await requireLifecycleScope(c, deps);
    if (scope instanceof Response) return scope;
    const { orgId, targetUserId, actor, audit, withOrgLock } = scope;

    const target = await withOrgLock(orgId, async () => {
      const roster = await identity.listTeamUsers(orgId);
      const current = requireTeamTarget(roster, targetUserId);
      assertCanManageTarget(actor.permissions, current);
      const refusal = lastAdminRefusal({ roster, targetUserId, action: "remove_role" });
      if (refusal) throw new ValidationError("user", refusal);

      await identity.removeStaffRole(orgId, targetUserId);
      return current;
    });

    await recordLifecycle(audit, {
      orgId,
      action: "auth.user.staff_role_removed",
      actorId: actor.userId,
      target,
      before: { state: target.state, role: target.role },
      after: { state: target.state, role: null },
    });

    return ok(c, teamRouteTable.removeRole.response.parse({ ok: true }));
  });

  routes.post("/:orgId/users/:userId/mfa/reset", async (c) => {
    const scope = await requireLifecycleScope(c, deps);
    if (scope instanceof Response) return scope;
    const { orgId, targetUserId, actor, audit, withOrgLock } = scope;

    const { target, removed } = await withOrgLock(orgId, async () => {
      const roster = await identity.listTeamUsers(orgId);
      const current = requireTeamTarget(roster, targetUserId);
      assertCanManageTarget(actor.permissions, current);

      const result = await identity.resetMfa(orgId, targetUserId);
      return { target: current, removed: result.removed };
    });

    await recordLifecycle(audit, {
      orgId,
      action: "auth.user.mfa_reset",
      actorId: actor.userId,
      target,
      // The public route stays `mfa/reset`; the row names the factor that was actually removed.
      extra: { factor: "totp" },
      before: { mfaEnrolled: target.mfaEnrolled },
      after: { mfaEnrolled: false, removed },
    });

    return ok(c, teamRouteTable.resetMfa.response.parse({ ok: true, removed }));
  });

  routes.post("/:orgId/users/:userId/password-reset", async (c) => {
    const scope = await requireLifecycleScope(c, deps);
    if (scope instanceof Response) return scope;
    const { orgId, targetUserId, actor, audit, withOrgLock } = scope;

    const target = await withOrgLock(orgId, async () => {
      const roster = await identity.listTeamUsers(orgId);
      const current = requireTeamTarget(roster, targetUserId);
      assertCanManageTarget(actor.permissions, current);

      // Reuses the existing request path (auth config gate, slug, ZITADEL reset link) rather than a second sender.
      await identity.requestPasswordReset({ orgId, email: current.email });
      return current;
    });

    await recordLifecycle(audit, {
      orgId,
      action: "auth.user.password_reset_requested",
      actorId: actor.userId,
      target,
      before: { state: target.state, role: target.role },
      after: { state: target.state, role: target.role, passwordResetRequested: true },
    });

    return ok(c, teamRouteTable.passwordReset.response.parse({ ok: true }));
  });

  routes.patch("/:orgId/users/:userId/profile", async (c) => {
    const scope = await requireLifecycleScope(c, deps);
    if (scope instanceof Response) return scope;
    const { orgId, targetUserId, actor, audit, withOrgLock } = scope;

    const body = parseBody(
      teamProfileUpdateSchema.safeParse(await c.req.json()),
      "profile payload",
    );

    const target = await withOrgLock(orgId, async () => {
      const roster = await identity.listTeamUsers(orgId);
      const current = requireTeamTarget(roster, targetUserId);
      assertCanManageTarget(actor.permissions, current);

      await identity.updateProfile(orgId, targetUserId, { displayName: body.displayName });
      return current;
    });

    await recordLifecycle(audit, {
      orgId,
      action: "auth.user.profile_updated",
      actorId: actor.userId,
      target,
      before: { displayName: target.displayName },
      after: { displayName: body.displayName },
    });

    return ok(c, teamRouteTable.updateProfile.response.parse({ ok: true }));
  });

  /**
   * The caller's own display-name edit (L59, ADMIN-ACCESS §5.3).
   *
   * A different authority from the manager route above: there is no `:userId` to point at someone else and no admin
   * capability — the target **is** the verified session user. It is therefore the one team route that does not take
   * the org lock: it does not read a roster or count admins, it just updates one profile. Email, username and
   * password remain separate flows. The audit row names one person twice (actor = subject), which is how
   * `evidence.listAudit(org, "user", id)` finds a self action.
   */
  routes.patch("/:orgId/me/profile", async (c) => {
    const siteId = c.req.param("orgId");
    if (!siteId) return notFound(c);
    const orgId = await resolveRouteOrgId(tenantSettings, siteId);
    if (!orgId) return notFound(c);

    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;

    const auth = await requireAuthenticatedUser(c);
    if (auth instanceof Response) return auth;

    const body = parseBody(
      teamProfileUpdateSchema.safeParse(await c.req.json()),
      "profile payload",
    );
    // Refuse before applying if the change could not be audited (same rule as every lifecycle write).
    const audit = requireAuditSink(deps);

    await identity.updateProfile(orgId, auth.userId, { displayName: body.displayName });

    const email =
      typeof auth.payload.email === "string" && auth.payload.email.trim()
        ? auth.payload.email
        : undefined;
    await recordLifecycle(audit, {
      orgId,
      action: "auth.user.profile_updated",
      actorId: auth.userId,
      // The session is the target and the actor: a self edit has no other person in it.
      target: email ? { userId: auth.userId, email } : { userId: auth.userId },
      after: { displayName: body.displayName },
    });

    return ok(c, teamRouteTable.updateOwnProfile.response.parse({ ok: true }));
  });
}
