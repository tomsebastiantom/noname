import type { PermissionKey } from "@noname/auth";
import { teamAvatarUrl, teamRouteTable } from "@noname/contracts";
import type { Context, Hono } from "hono";
import { requireAuthenticatedUser } from "../../../../kernel/auth/http/guards";
import {
  ConflictError,
  DomainError,
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
} from "../../../../kernel/errors/domain-error";
import { created, error, noContent, notFound, ok } from "../../../../kernel/http/respond";
import { AVATAR_MAX_UPLOAD_BYTES } from "../../../../kernel/media/avatar-image";
import { assertActingOrg } from "../../../../platform/acting-org";
import { parseBody } from "../../../../platform/parse-body";
import { resolveRouteOrgId } from "../../../../platform/site-id";
import { noteSwallowed } from "../../../../platform/swallowed";
import { clientAddressFromHeaders } from "../../avatar-rate-limit";
import type { AvatarRef, TeamUser } from "../../ports";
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
    idempotencyKey?: string;
  },
): Promise<void> {
  await audit({
    orgId: input.orgId,
    action: input.action,
    actorType: "user",
    subjectType: "user",
    actorId: input.actorId,
    subjectId: input.target.userId,
    ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
    metadata: {
      ...(input.extra ?? {}),
      ...(input.target.email ? { targetEmail: input.target.email } : {}),
      ...(input.before ? { before: input.before } : {}),
      ...(input.after ? { after: input.after } : {}),
    },
  });
}

/** What a self-service avatar route needs: the site segment (for the delivered URL), the resolved org and the caller. */
type SelfAvatarScope = {
  siteId: string;
  orgId: string;
  auth: { userId: string; userToken: string; payload: Record<string, unknown> };
};

/**
 * The shared preamble for the two self avatar writes.
 *
 * The target is the verified session: there is no `:userId` to tamper with (RFC D3), and the authority is the person's
 * staff role in this org, not a content permission. An avatar is a profile fact, so `content:draft_write` would be the
 * wrong capability and a customer must be refused even though their session is valid.
 */
async function requireAvatarSelfScope(
  c: Context,
  deps: IdentityRouteDeps,
): Promise<SelfAvatarScope | Response> {
  const siteId = c.req.param("orgId");
  if (!siteId) return notFound(c);
  const orgId = await resolveRouteOrgId(deps.tenantSettings, siteId);
  if (!orgId) return notFound(c);

  const crossTenant = assertActingOrg(c, orgId);
  if (crossTenant) return crossTenant;

  const auth = await requireAuthenticatedUser(c);
  if (auth instanceof Response) return auth;

  const role = await deps.identity.getTeamUserRole(orgId, auth.userId);
  if (!role) {
    // 403, not 404: the caller is known and authenticated; they are simply not a member of staff. Customers render
    // initials and never see the control.
    return error(c, "Only team members can change their profile photo.", 403);
  }

  return { siteId, orgId, auth };
}

/**
 * Multipart framing overhead a legitimate upload may add: boundaries, the small per-part headers and the file's
 * `Content-Disposition`. Anything above `AVATAR_MAX_UPLOAD_BYTES + this` is refused before it is buffered.
 */
const MULTIPART_OVERHEAD_BYTES = 64 * 1024;

/** The hard ceiling on the bytes this route will ever pull off the wire for one upload. */
const MAX_AVATAR_REQUEST_BYTES = AVATAR_MAX_UPLOAD_BYTES + MULTIPART_OVERHEAD_BYTES;

function tooLargeAvatar(declaredLength?: number): DomainError {
  return new DomainError(
    `Avatar images are limited to ${AVATAR_MAX_UPLOAD_BYTES / (1024 * 1024)} MB.`,
    "AVATAR_TOO_LARGE",
    413,
    { maxBytes: AVATAR_MAX_UPLOAD_BYTES, ...(declaredLength ? { declaredLength } : {}) },
  );
}

/**
 * A `ReadableStream` that forwards bytes until the cap is crossed, then errors.
 *
 * This is the guard a `Content-Length` check cannot be: the edge rebuilds headers and forwards the body as a stream, so an
 * upload that arrives through the proxy is chunked and declares no length. `formData()` reads the whole body, so the cap
 * must live on the stream it reads. Once it trips, the source stops being pulled, which is what keeps an unbounded body
 * out of memory.
 */
function capRequestBytes(
  source: ReadableStream<Uint8Array>,
  maxBytes: number,
): { stream: ReadableStream<Uint8Array>; exceeded: () => boolean } {
  let seen = 0;
  let exceeded = false;
  const capped = source.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > maxBytes) {
          exceeded = true;
          controller.error(new Error("avatar upload exceeds the byte cap"));
          return;
        }
        controller.enqueue(chunk);
      },
    }),
  );
  return { stream: capped, exceeded: () => exceeded };
}

/**
 * Read the multipart `file` field from a body whose size is bounded, whatever the transport says.
 *
 * Three layers, cheapest first: a declared `Content-Length` over the cap is refused before any read; the body stream is
 * then capped so a chunked body (the shape every proxied upload arrives in) cannot buffer past `MAX_AVATAR_REQUEST_BYTES`;
 * and the media module re-checks the real file length and magic, because headers and multipart declarations are claims.
 */
async function readMultipartAvatar(c: Context): Promise<{ bytes: Buffer; declaredMime: string }> {
  const declaredLength = Number.parseInt(c.req.header("content-length") ?? "", 10);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_AVATAR_REQUEST_BYTES) {
    throw tooLargeAvatar(declaredLength);
  }

  const rawBody = c.req.raw.body;
  if (!rawBody) {
    throw new ValidationError("file", "expected a multipart/form-data body");
  }
  const { stream, exceeded } = capRequestBytes(rawBody, MAX_AVATAR_REQUEST_BYTES);

  // Re-frame the body so `formData()` parses the capped stream. `Content-Length` is dropped because it describes the
  // original body, not this re-framed one.
  const headers = new Headers(c.req.raw.headers);
  headers.delete("content-length");
  const cappedRequest = new Request(c.req.raw.url, {
    method: c.req.raw.method,
    headers,
    body: stream,
    // Node/undici requires this for a streaming request body.
    duplex: "half",
  } as unknown as RequestInit);

  let form: FormData;
  try {
    form = await cappedRequest.formData();
  } catch (cause) {
    if (exceeded()) throw tooLargeAvatar();
    noteSwallowed("auth.avatar-multipart", cause);
    throw new ValidationError("file", "expected a multipart/form-data body");
  }
  const file = form.get("file");
  if (!file || typeof file === "string" || typeof (file as Blob).arrayBuffer !== "function") {
    throw new ValidationError("file", "a multipart file field named 'file' is required");
  }
  const blob = file as Blob;
  if (blob.size > AVATAR_MAX_UPLOAD_BYTES) {
    throw tooLargeAvatar();
  }
  return {
    bytes: Buffer.from(await blob.arrayBuffer()),
    declaredMime: blob.type || "application/octet-stream",
  };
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

    // Lifecycle cleanup (H1): a deactivated person must not keep a fetchable profile photo, especially in a public
    // tenant. This runs only after the IdP state is committed, and every failure is recorded rather than surfaced:
    // the account is already deactivated, so failing the action would report a state change that did happen.
    let removedAvatar: { key: string; version: string } | null = null;
    try {
      removedAvatar = await identity.removeAvatar(orgId, targetUserId);
    } catch (cause) {
      noteSwallowed("auth.user.avatar-cleanup-on-deactivate", cause);
    }

    if (removedAvatar) {
      const idempotencyKey = `avatar:removed:${orgId}:${targetUserId}:${removedAvatar.version}`;
      try {
        await deps.enqueueAudit?.({
          orgId,
          action: "auth.user.avatar_removed",
          actorType: "user",
          actorId: actor.userId,
          subjectType: "user",
          subjectId: targetUserId,
          metadata: {
            reason: "deactivated",
            ...(target.email ? { targetEmail: target.email } : {}),
            before: { avatarVersion: removedAvatar.version },
          },
          idempotencyKey,
        });
        await recordLifecycle(audit, {
          orgId,
          action: "auth.user.avatar_removed",
          actorId: actor.userId,
          target,
          extra: { reason: "deactivated" },
          before: { avatarVersion: removedAvatar.version },
          idempotencyKey,
        });
      } catch (cause) {
        // The cleanup succeeded; only the supplementary audit row failed. Record it under its own site so it is not
        // confused with a failed byte/pointer cleanup.
        noteSwallowed("auth.user.avatar-audit-on-deactivate", cause);
      }
    }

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

    // Removing the staff role is offboarding from this store: the account stays (storefront access), but its profile
    // photo must not remain fetchable by the org, especially in a public tenant. Best-effort after the role committed.
    let removedAvatar: { key: string; version: string } | null = null;
    try {
      removedAvatar = await identity.removeAvatar(orgId, targetUserId);
    } catch (cause) {
      noteSwallowed("auth.user.avatar-cleanup-on-role-removal", cause);
    }
    if (removedAvatar) {
      const idempotencyKey = `avatar:removed:${orgId}:${targetUserId}:${removedAvatar.version}`;
      try {
        await deps.enqueueAudit?.({
          orgId,
          action: "auth.user.avatar_removed",
          actorType: "user",
          actorId: actor.userId,
          subjectType: "user",
          subjectId: targetUserId,
          metadata: {
            reason: "staff_role_removed",
            ...(target.email ? { targetEmail: target.email } : {}),
            before: { avatarVersion: removedAvatar.version },
          },
          idempotencyKey,
        });
        await recordLifecycle(audit, {
          orgId,
          action: "auth.user.avatar_removed",
          actorId: actor.userId,
          target,
          extra: { reason: "staff_role_removed" },
          before: { avatarVersion: removedAvatar.version },
          idempotencyKey,
        });
      } catch (cause) {
        noteSwallowed("auth.user.avatar-audit-on-role-removal", cause);
      }
    }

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

  /**
   * The caller's own avatar pointer (H1), for the account page.
   *
   * This is the resource that replaced the two avatar fields on `/session`: a signed-in surface fetches it once instead
   * of making every session pay for media. It is self-only by URL shape (there is no `:userId`), and a customer simply
   * has no pointer — `{ avatarUrl: null, version: null }` is a real answer, not a refusal.
   */
  routes.get("/:orgId/me/avatar", async (c) => {
    const siteId = c.req.param("orgId");
    if (!siteId) return notFound(c);
    const orgId = await resolveRouteOrgId(tenantSettings, siteId);
    if (!orgId) return notFound(c);

    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;

    const auth = await requireAuthenticatedUser(c);
    if (auth instanceof Response) return auth;

    const avatar = await identity.getAvatar(orgId, auth.userId);
    return ok(
      c,
      teamRouteTable.getOwnAvatar.response.parse({
        avatarUrl: avatar ? teamAvatarUrl(siteId, auth.userId, avatar.version) : null,
        version: avatar?.version ?? null,
      }),
    );
  });

  /**
   * Upload or replace the caller's own avatar (L60, RFC section 5).
   *
   * Order matters: authority and the audit sink first (an unauditable change is refused before any bytes are written),
   * then the bounded read, then the service's validate, re-encode, store, point and delete-old transaction. The response
   * carries the stable route with the new version; a signed storage URL never reaches the client.
   */
  routes.post("/:orgId/me/avatar", async (c) => {
    const scope = await requireAvatarSelfScope(c, deps);
    if (scope instanceof Response) return scope;
    const { siteId, orgId, auth } = scope;
    const audit = requireAuditSink(deps);

    if (deps.avatarUploadRateLimit && !(await deps.avatarUploadRateLimit(orgId, auth.userId))) {
      return error(c, "Too many photo uploads. Try again in a few minutes.", 429);
    }

    const upload = await readMultipartAvatar(c);
    // The state check and the write share the deactivation's cross-replica lock (H1 race fix): a deactivation either
    // completes first (this upload then sees INACTIVE and refuses) or waits until this upload finishes and sweeps the
    // new object in its cleanup. A deactivated account with an unexpired token cannot recreate a photo.
    //
    // The mirror write and the old-object delete happen only after this lock's transaction **commits** (H1 round 4):
    // doing them inside would delete the old bytes before the pointer commits, so a commit failure would roll back to a
    // row whose object is already gone.
    type UploadedAvatar = { stored: AvatarRef; previous: AvatarRef | null };
    const uploadState: { pending: UploadedAvatar | null } = { pending: null };
    let auditQueued = false;
    let committed: UploadedAvatar;
    try {
      committed = await deps.withOrgLock(orgId, async (tx) => {
        const account = await identity.getTeamUserState(orgId, auth.userId);
        if (!account.resolved) {
          // The role read passed but the account no longer resolves in the IdP. Refuse the write; this is not a stale
          // UI state, so it is a 403 rather than a retryable 409.
          throw new DomainError(
            "This account no longer resolves in the identity provider.",
            "AVATAR_ACCOUNT_UNAVAILABLE",
            403,
          );
        }
        if (account.state === null) {
          // The IdP answered without a state. That is "could not verify", not "deactivated": a 403 here would tell every
          // active user their account is inactive (H1 round 3 P3).
          throw new DomainError(
            "The account state could not be verified. Try again shortly.",
            "AVATAR_ACCOUNT_STATE_UNKNOWN",
            503,
          );
        }
        if (account.state !== USER_STATE_ACTIVE) {
          throw new DomainError(
            "Only an active account can change its profile photo.",
            "AVATAR_ACCOUNT_INACTIVE",
            403,
            { state: account.state },
          );
        }
        // The pointer write uses the lock's connection: no second pool connection is borrowed while the lock is held.
        const pending = await identity.uploadAvatar(orgId, auth.userId, upload, {
          pointers: tx.avatarPointers,
        });
        uploadState.pending = pending;
        auditQueued = Boolean(tx.enqueueAudit);
        await tx.enqueueAudit?.({
          orgId,
          action: "auth.user.avatar_updated",
          actorType: "user",
          actorId: auth.userId,
          subjectType: "user",
          subjectId: auth.userId,
          metadata: {
            ...(typeof auth.payload.email === "string" && auth.payload.email.trim()
              ? { targetEmail: auth.payload.email }
              : {}),
            after: { avatarVersion: pending.stored.version },
          },
          idempotencyKey: `avatar:updated:${orgId}:${auth.userId}:${pending.stored.version}`,
        });
        return pending;
      });
    } catch (cause) {
      // The transaction did not commit: no pointer row names the new object. Remove the bytes; the old row and its
      // object are untouched, and the mirror has not been written.
      if (uploadState.pending) {
        await identity.discardAvatarUpload(uploadState.pending.stored);
      }
      throw cause;
    }

    // Committed order: bytes → pointer commit → mirror → delete previous object.
    await identity.finalizeAvatarUpload(orgId, auth.userId, committed.stored, committed.previous);
    const stored = committed.stored;

    const email =
      typeof auth.payload.email === "string" && auth.payload.email.trim()
        ? auth.payload.email
        : undefined;
    try {
      await recordLifecycle(audit, {
        orgId,
        action: "auth.user.avatar_updated",
        actorId: auth.userId,
        target: email ? { userId: auth.userId, email } : { userId: auth.userId },
        after: { avatarVersion: stored.version },
        idempotencyKey: `avatar:updated:${orgId}:${auth.userId}:${stored.version}`,
      });
    } catch (cause) {
      // The outbox row committed with the pointer; a direct-sink hiccup must not turn a successful upload into a 503.
      if (!auditQueued) throw cause;
      noteSwallowed("auth.user.avatar-audit-deferred", cause);
    }

    return created(
      c,
      teamRouteTable.uploadAvatar.response.parse({
        avatarUrl: teamAvatarUrl(siteId, auth.userId, stored.version),
        version: stored.version,
      }),
    );
  });

  /**
   * Remove the caller's avatar (L60). Idempotent: removing one that does not exist is still a 204 (the asked-for end
   * state holds), and only an actual removal writes an audit row; `before` carries the version that was dropped.
   */
  routes.delete("/:orgId/me/avatar", async (c) => {
    const scope = await requireAvatarSelfScope(c, deps);
    if (scope instanceof Response) return scope;
    const { orgId, auth } = scope;
    const audit = requireAuditSink(deps);

    const removed = await identity.removeAvatar(orgId, auth.userId);
    if (removed) {
      const email =
        typeof auth.payload.email === "string" && auth.payload.email.trim()
          ? auth.payload.email
          : undefined;
      const idempotencyKey = `avatar:removed:${orgId}:${auth.userId}:${removed.version}`;
      const auditQueued = Boolean(deps.enqueueAudit);
      await deps.enqueueAudit?.({
        orgId,
        action: "auth.user.avatar_removed",
        actorType: "user",
        actorId: auth.userId,
        subjectType: "user",
        subjectId: auth.userId,
        metadata: {
          ...(email ? { targetEmail: email } : {}),
          before: { avatarVersion: removed.version },
        },
        idempotencyKey,
      });
      try {
        await recordLifecycle(audit, {
          orgId,
          action: "auth.user.avatar_removed",
          actorId: auth.userId,
          target: email ? { userId: auth.userId, email } : { userId: auth.userId },
          before: { avatarVersion: removed.version },
          idempotencyKey,
        });
      } catch (cause) {
        if (!auditQueued) throw cause;
        noteSwallowed("auth.user.avatar-audit-deferred-on-remove", cause);
      }
    }

    return noContent(c);
  });

  /**
   * The stable avatar read (L60, RFC D4/D10/D12; local projection H1).
   *
   * `avatarVisibility` decides only who may fetch: `team` requires a signed-in caller acting for this org; `public` (an
   * explicit, audited tenant decision) serves anonymously behind a per-address limiter. Neither path reads ZITADEL: the
   * pointer is the local projection row, and a row exists only because a staff member uploaded. The target-roster read
   * that used to run in team mode is gone with it — the row set is the roster fact this route needs, and it no longer
   * costs a project-authorization call per image.
   *
   * Both paths answer 404 for a missing avatar, a foreign user (their id has no row under this org), or a stale `?v=`;
   * the version is a cache key, so an old URL can never resurrect replaced bytes.
   *
   * The bytes are streamed from the private bucket. There is no `Location` header and no signed URL in the response, so
   * the private object address is never handed to the browser. The route stays the authority in both modes.
   */
  routes.get("/:orgId/users/:userId/avatar", async (c) => {
    const siteId = c.req.param("orgId");
    if (!siteId) return notFound(c);
    const orgId = await resolveRouteOrgId(tenantSettings, siteId);
    if (!orgId) return notFound(c);
    const targetUserId = c.req.param("userId");
    if (!targetUserId) return notFound(c);

    // Resolve the credential before the policy read: a same-org authenticated caller is the only one exempt from the
    // anonymous bucket. A valid token from ANOTHER org is still an anonymous public read for this tenant (and must not
    // bypass its bucket); an invalid/stale token is anonymous too. The guard is cheap without a token (it returns 401
    // before any verification), and it is the one authority on whether the caller is authenticated.
    let sameOrgAuth: {
      userId: string;
      userToken: string;
      payload: Record<string, unknown>;
    } | null = null;
    const credentialFailure = await requireAuthenticatedUser(c);
    const crossTenant = credentialFailure instanceof Response ? null : assertActingOrg(c, orgId);
    if (!(credentialFailure instanceof Response) && !crossTenant) {
      sameOrgAuth = credentialFailure;
    }

    /**
     * Charge one anonymous read to the client address the edge forwarded. Returns the refusal when the bucket is
     * exhausted, or `null` when the read may proceed (no limiter, no address, under the limit, or counter outage).
     *
     * Charged **before** the tenant visibility read: a flood must not reach the settings read (H1). The bucket is scoped
     * by org and keyed by a per-tenant address hash, so one tenant's addresses cannot exhaust another's allowance.
     */
    const chargeAnonymousRead = async (): Promise<Response | null> => {
      if (!deps.avatarAnonymousReadRateLimit) return null;
      const clientAddress = clientAddressFromHeaders(c.req.raw.headers);
      if (!clientAddress) return null;
      const admission = await deps.avatarAnonymousReadRateLimit(orgId, clientAddress);
      if (admission.allowed) return null;
      const refusal = error(c, "Too many avatar requests. Try again shortly.", 429);
      refusal.headers.set("Retry-After", String(admission.retryAfterSeconds));
      refusal.headers.set("Cache-Control", "no-store");
      return refusal;
    };

    if (!sameOrgAuth) {
      const refusal = await chargeAnonymousRead();
      if (refusal) return refusal;
    }

    const visibility = await identity.getAvatarVisibility(orgId);
    /**
     * In team mode even the refusals are private: a shared cache must not keep a 401/404 for a team avatar and replay it
     * as if it were a public answer (RFC section 6: "team mode 401/403/404 with `private` cache").
     */
    const asTeamResponse = (response: Response): Response => {
      if (visibility === "team") response.headers.set("Cache-Control", "private, max-age=300");
      return response;
    };

    if (visibility === "team") {
      if (!sameOrgAuth) {
        // Invalid/missing credential → 401; a valid token from another org → 404. Neither is a grant, and neither is
        // charged differently (the bucket already ran above).
        if (credentialFailure instanceof Response) return asTeamResponse(credentialFailure);
        if (crossTenant) return asTeamResponse(crossTenant);
        return asTeamResponse(error(c, "Authentication required", 401));
      }
    }

    const image = await identity.getAvatarImage(orgId, targetUserId, c.req.query("v") || undefined);
    if (!image) return asTeamResponse(notFound(c));

    const etag = `"${image.version}"`;
    const cacheControl =
      // Public bytes are safe to cache only revalidated: a delete or a switch back to `team` must take effect on the
      // next request, not after a 5-minute CDN window. ETag/304 keeps the revalidation cheap.
      visibility === "public" ? "public, max-age=0, must-revalidate" : "private, max-age=300";
    if (c.req.header("if-none-match") === etag) {
      return c.body(null, 304, { ETag: etag, "Cache-Control": cacheControl });
    }

    return c.body(new Uint8Array(image.bytes), 200, {
      "Cache-Control": cacheControl,
      ETag: etag,
      "Content-Type": image.contentType,
      "Content-Length": String(image.bytes.length),
      "X-Content-Type-Options": "nosniff",
    });
  });
}
