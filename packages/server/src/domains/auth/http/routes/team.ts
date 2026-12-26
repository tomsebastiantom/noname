import type { PermissionKey, StaffRole } from "@noname/auth";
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
import { parsePageRequest } from "../../../../kernel/http/pagination";
import { created, error, noContent, notFound, ok } from "../../../../kernel/http/respond";
import { AVATAR_MAX_UPLOAD_BYTES } from "../../../../kernel/media/avatar-image";
import { assertActingOrg } from "../../../../platform/acting-org";
import { parseBody } from "../../../../platform/parse-body";
import { resolveRouteOrgId } from "../../../../platform/site-id";
import { noteSwallowed } from "../../../../platform/swallowed";
import { clientAddressFromHeaders } from "../../avatar-rate-limit";
import type { LifecycleAttempt, LifecycleAttemptStore } from "../../lifecycle-attempts";
import {
  AUTH_TEAM_USERS_CURSOR_KIND,
  assertTeamUserCursorPosition,
  authCursorCodec,
  authTeamUsersFingerprint,
  normalizeAuthListSearch,
} from "../../pagination";
import type { AvatarRef, TeamUser } from "../../ports";
import {
  lastAdminRefusal,
  USER_STATE_ACTIVE,
  USER_STATE_INACTIVE,
  USER_STATE_LOCKED,
} from "../../scope/last-admin";
import { lifecycleTargetRefusal } from "../../scope/role-assignment";
import { rejectUnknownAuthPageQuery } from "../page-query";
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
 * Every action writes a durable attempt (with its occurrence time and audit payload) before the IdP call, marks it
 * applied after the provider accepts, and finalizes the audit from that attempt. An audit-sink failure therefore leaves
 * the intent open for the next request to finalize rather than losing the evidence or turning the retry into a 409.
 * If the sink is not configured the action is refused before it is applied.
 */

/** The injected audit sink, non-optional: a lifecycle route refuses to run without one. */
type AuditSink = NonNullable<IdentityRouteDeps["audit"]>;

/** What the actor and the acting org are, once the route has passed its guards. */
type LifecycleScope = {
  orgId: string;
  targetUserId: string;
  actor: { userId: string; permissions: PermissionKey[] };
  audit: AuditSink;
  attempts: LifecycleAttemptStore;
  withOrgLock: OrgLock;
  /** Self-service routes may finalize an attempt for the acting user without the admin target cap. */
  selfService?: boolean;
};

function requireAuditSink(deps: IdentityRouteDeps): AuditSink {
  if (!deps.audit) {
    throw new ServiceUnavailableError(
      "Refusing a user lifecycle change: the audit sink is not configured",
    );
  }
  return deps.audit;
}

/** The lifecycle protocol's durable intent store: production always supplies it; a missing one refuses the write. */
function requireLifecycleAttempts(deps: IdentityRouteDeps): LifecycleAttemptStore {
  if (!deps.lifecycleAttempts) {
    throw new ServiceUnavailableError(
      "Refusing a user lifecycle change: the lifecycle attempt store is not configured",
    );
  }
  return deps.lifecycleAttempts;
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
    attempts: requireLifecycleAttempts(deps),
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
  assertCanManageRole(permissions, target.role);
}

function assertCanManageRole(permissions: Iterable<PermissionKey>, role: StaffRole | null): void {
  const refusal = lifecycleTargetRefusal(permissions, role);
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
    occurredAt?: Date;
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
    ...(input.occurredAt ? { occurredAt: input.occurredAt } : {}),
    metadata: {
      ...(input.extra ?? {}),
      ...(input.target.email ? { targetEmail: input.target.email } : {}),
      ...(input.before ? { before: input.before } : {}),
      ...(input.after ? { after: input.after } : {}),
    },
  });
}

/** The flat metadata shape the existing audit callers and evidence chain expect. */
function lifecycleMetadata(input: {
  target: { userId: string; email?: string };
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  extra?: Record<string, unknown>;
}): Record<string, unknown> {
  return {
    ...(input.extra ?? {}),
    ...(input.target.email ? { targetEmail: input.target.email } : {}),
    ...(input.before ? { before: input.before } : {}),
    ...(input.after ? { after: input.after } : {}),
  };
}

function attemptTarget(attempt: LifecycleAttempt): { userId: string; email?: string } {
  const email = attempt.metadata?.targetEmail;
  return {
    userId: attempt.targetUserId,
    ...(typeof email === "string" && email ? { email } : {}),
  };
}

/**
 * A retry may finish an earlier attempt, so it must still pass the actor cap against the role recorded when the
 * attempt began. This stops a lower-privileged retry from finalizing an admin-targeted write it could not start.
 */
function assertCanResumeAuthority(scope: LifecycleScope, attempt: LifecycleAttempt): void {
  if (scope.selfService && scope.actor.userId === attempt.targetUserId) return;
  const before = attempt.metadata?.before;
  const legacyRole =
    before && typeof before === "object" && "role" in before
      ? (before as { role?: unknown }).role
      : null;
  const role = attempt.targetRole ?? (typeof legacyRole === "string" ? legacyRole : null);
  if (typeof role === "string") assertCanManageRole(scope.actor.permissions, role as StaffRole);
}

/** The requested end-state recorded in the attempt, used to key retries by payload and not just by action. */
function recordedAfterValue(attempt: LifecycleAttempt, key: string): unknown {
  const after = attempt.metadata?.after;
  return after && typeof after === "object" ? (after as Record<string, unknown>)[key] : undefined;
}

/**
 * A definitive provider rejection is a 4xx (except timeout/rate-limit) from the IdP; the provider answered "no" and
 * did not apply the change, so the intent can be retired. The ZITADEL adapters wrap non-OK responses in a typed
 * `ServiceUnavailableError` with the upstream status in `details.status`; read that before falling back to the local
 * HTTP status. Timeouts, network failures and 5xx responses are ambiguous: ZITADEL may have applied the write before
 * the answer was lost, so the attempt must stay open for observed-state reconciliation on retry (D-021 P2-1).
 */
function definitiveProviderRejection(cause: unknown): string | null {
  if (!(cause instanceof DomainError)) return null;
  const details = cause.details;
  const upstreamStatus =
    details && typeof details === "object" && typeof details.status === "number"
      ? details.status
      : cause.httpStatus;
  if (upstreamStatus < 400 || upstreamStatus >= 500) return null;
  if (upstreamStatus === 408 || upstreamStatus === 429) return null;
  const providerCode =
    details &&
    typeof details === "object" &&
    "code" in details &&
    (typeof details.code === "number" || typeof details.code === "string")
      ? details.code
      : cause.code;
  return `provider_rejected:${upstreamStatus}:${providerCode}`;
}

/**
 * Commit the audit row and retire the durable intent. The audit call is idempotent by the attempt's key: if the row
 * was written but this mark failed, a retry re-sends the same key and the evidence service returns the existing row.
 */
async function finalizeAttempt(scope: LifecycleScope, attempt: LifecycleAttempt): Promise<void> {
  await scope.audit({
    orgId: attempt.orgId,
    action: attempt.action,
    actorType: "user",
    subjectType: "user",
    actorId: attempt.actorId,
    subjectId: attempt.targetUserId,
    occurredAt: attempt.occurredAt,
    idempotencyKey: attempt.idempotencyKey,
    ...(attempt.metadata ? { metadata: attempt.metadata } : {}),
  });
  await scope.attempts.markFinalized(attempt.id);
}

async function finalizeProviderApplied(
  scope: LifecycleScope,
  attempt: LifecycleAttempt,
): Promise<void> {
  assertCanResumeAuthority(scope, attempt);
  await finalizeAttempt(scope, attempt);
}

/**
 * Open attempts are serialized by the org lock, so normally there is at most the current action's one. A retry after
 * an audit failure sees `provider_applied` and finalizes without calling ZITADEL again. A pending attempt for another
 * action means its provider outcome is still unknown; letting a new action proceed would lose or reorder that intent,
 * so it is refused until that action is retried and reconciled.
 */
async function resolveOpenAttempt(
  scope: LifecycleScope,
  action: string,
): Promise<LifecycleAttempt | null> {
  const open = await scope.attempts.findOpenForTarget(scope.orgId, scope.targetUserId);
  let matching: LifecycleAttempt | null = null;
  for (const attempt of open) {
    if (attempt.action === action) {
      matching = matching ?? attempt;
      continue;
    }
    if (attempt.status === "pending") {
      throw new ConflictError(
        "Another lifecycle change is awaiting confirmation — retry that action first",
        { action: attempt.action, attemptId: attempt.id, userId: scope.targetUserId },
      );
    }
    await finalizeProviderApplied(scope, attempt);
  }
  return matching;
}

/**
 * The attempt protocol around one provider write: intent (with occurredAt) before the IdP call, a durable
 * `provider_applied` marker after it, then the audit and finalization. Only a definitive provider rejection retires the
 * intent; ambiguous timeouts/5xx leave it pending for observed-state reconciliation. An audit failure must **not**
 * retire it either, because that is exactly the evidence the next retry finalizes.
 */
async function executeLifecycleWrite<T>(
  scope: LifecycleScope,
  input: {
    action: string;
    targetRole?: string | null;
    metadata: Record<string, unknown>;
    run: () => Promise<T>;
    metadataAfter?: (value: T) => Record<string, unknown>;
  },
): Promise<T> {
  const attempt = await scope.attempts.begin({
    orgId: scope.orgId,
    action: input.action,
    targetUserId: scope.targetUserId,
    targetRole: input.targetRole ?? null,
    actorId: scope.actor.userId,
    occurredAt: new Date(),
    metadata: input.metadata,
  });
  let value: T;
  try {
    value = await input.run();
  } catch (cause) {
    const rejection = definitiveProviderRejection(cause);
    if (rejection) {
      try {
        await scope.attempts.markProviderFailed(attempt.id, rejection);
      } catch (markCause) {
        noteSwallowed("auth.lifecycle-attempt-mark-failed", markCause);
      }
    }
    throw cause;
  }
  const applied = await scope.attempts.markProviderApplied(
    attempt.id,
    input.metadataAfter ? input.metadataAfter(value) : input.metadata,
  );
  await finalizeAttempt(scope, applied);
  return value;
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
    const rejected = rejectUnknownAuthPageQuery(c, ["q"]);
    if (rejected) return rejected;
    const q = normalizeAuthListSearch(c.req.query("q"));
    if (q.length > 200) {
      return error(c, "q must be at most 200 characters", 400, "BAD_REQUEST");
    }

    const request = parsePageRequest(c, {
      codec: deps.cursorCodec ?? authCursorCodec(),
      kind: AUTH_TEAM_USERS_CURSOR_KIND,
      fingerprint: authTeamUsersFingerprint(q),
    });
    const position =
      request.position === null ? null : assertTeamUserCursorPosition(request.position);
    const page = await identity.listTeamUsersPage(orgId, {
      limit: request.limit,
      position,
      ...(q ? { q } : {}),
    });
    return ok(c, teamRouteTable.users.response.parse(page));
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
    const { orgId, targetUserId, actor, attempts, withOrgLock } = scope;

    const body = parseBody(teamRoleUpdateSchema.safeParse(await c.req.json()), "role payload");
    // Unchanged rule: which *role* this caller may hand out (admin only for admin; access manager capped).
    await assertCanAssignRole(c, body.role);

    await withOrgLock(orgId, async () => {
      let open = await resolveOpenAttempt(scope, "auth.user.role_changed");
      if (open?.status === "provider_applied") {
        const requestedMatches = recordedAfterValue(open, "role") === body.role;
        await finalizeProviderApplied(scope, open);
        // The old provider write happened and is audited; a retry with a different requested role is a fresh command.
        if (requestedMatches) return;
        open = null;
      }

      const roster = await identity.listTeamUsers(orgId);
      // A role can be granted to a user who is not staff yet (their first role); the person-level guards only apply
      // when there is a current staff role to examine.
      const current = roster.find((entry) => entry.userId === targetUserId) ?? null;
      if (open?.status === "pending") {
        const recordedRole = recordedAfterValue(open, "role");
        // Reconcile against the attempt's recorded requested role, not a possibly different retry body.
        if (typeof recordedRole === "string" && current?.role === recordedRole) {
          assertCanResumeAuthority(scope, open);
          const applied = await attempts.markProviderApplied(open.id, open.metadata ?? {});
          await finalizeAttempt(scope, applied);
          if (recordedRole === body.role) return;
        } else {
          await attempts.markProviderFailed(open.id, "provider_not_applied");
        }
        open = null;
      }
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

      await executeLifecycleWrite(scope, {
        action: "auth.user.role_changed",
        targetRole: current?.role ?? null,
        metadata: lifecycleMetadata({
          target: current
            ? { userId: targetUserId, email: current.email }
            : { userId: targetUserId },
          before: { state: current?.state ?? null, role: current?.role ?? null },
          after: { state: current?.state ?? null, role: body.role },
        }),
        run: () => identity.updateTeamUserRole(orgId, targetUserId, body.role),
      });
    });

    return ok(c, teamRouteTable.updateRole.response.parse({ ok: true }));
  });

  routes.post("/:orgId/users/:userId/deactivate", async (c) => {
    const scope = await requireLifecycleScope(c, deps);
    if (scope instanceof Response) return scope;
    const { orgId, targetUserId, actor, audit, attempts, withOrgLock } = scope;

    const target = await withOrgLock(orgId, async () => {
      const open = await resolveOpenAttempt(scope, "auth.user.deactivated");
      if (open?.status === "provider_applied") {
        await finalizeProviderApplied(scope, open);
        return attemptTarget(open);
      }

      const roster = await identity.listTeamUsers(orgId);
      const current = requireTeamTarget(roster, targetUserId);
      if (open?.status === "pending") {
        if (current.state === USER_STATE_INACTIVE) {
          assertCanResumeAuthority(scope, open);
          const applied = await attempts.markProviderApplied(open.id, open.metadata ?? {});
          await finalizeAttempt(scope, applied);
          return current;
        }
        await attempts.markProviderFailed(open.id, "provider_not_applied");
      }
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

      await executeLifecycleWrite(scope, {
        action: "auth.user.deactivated",
        targetRole: current.role,
        metadata: lifecycleMetadata({
          target: current,
          before: { state: current.state, role: current.role },
          after: { state: USER_STATE_INACTIVE, role: current.role },
        }),
        run: () => identity.deactivateUser(orgId, targetUserId),
      });
      return current;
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
    const { orgId, targetUserId, actor, attempts, withOrgLock } = scope;

    await withOrgLock(orgId, async () => {
      const open = await resolveOpenAttempt(scope, "auth.user.reactivated");
      if (open?.status === "provider_applied") {
        await finalizeProviderApplied(scope, open);
        return;
      }

      const roster = await identity.listTeamUsers(orgId);
      const current = requireTeamTarget(roster, targetUserId);
      if (open?.status === "pending") {
        if (current.state === USER_STATE_ACTIVE) {
          assertCanResumeAuthority(scope, open);
          const applied = await attempts.markProviderApplied(open.id, open.metadata ?? {});
          await finalizeAttempt(scope, applied);
          return;
        }
        await attempts.markProviderFailed(open.id, "provider_not_applied");
      }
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

      await executeLifecycleWrite(scope, {
        action: "auth.user.reactivated",
        targetRole: current.role,
        metadata: lifecycleMetadata({
          target: current,
          before: { state: current.state, role: current.role },
          after: { state: USER_STATE_ACTIVE, role: current.role },
        }),
        run: () => identity.reactivateUser(orgId, targetUserId),
      });
    });

    return ok(c, teamRouteTable.reactivate.response.parse({ ok: true }));
  });

  routes.delete("/:orgId/users/:userId/role", async (c) => {
    const scope = await requireLifecycleScope(c, deps);
    if (scope instanceof Response) return scope;
    const { orgId, targetUserId, actor, audit, attempts, withOrgLock } = scope;

    const target = await withOrgLock(orgId, async () => {
      const open = await resolveOpenAttempt(scope, "auth.user.staff_role_removed");
      if (open?.status === "provider_applied") {
        await finalizeProviderApplied(scope, open);
        return attemptTarget(open);
      }

      const roster = await identity.listTeamUsers(orgId);
      if (open?.status === "pending") {
        const current = roster.find((entry) => entry.userId === targetUserId) ?? null;
        if (!current) {
          // The role is already gone in the IdP: the provider write happened before the marker was recorded.
          assertCanResumeAuthority(scope, open);
          const applied = await attempts.markProviderApplied(open.id, open.metadata ?? {});
          await finalizeAttempt(scope, applied);
          return attemptTarget(applied);
        }
        await attempts.markProviderFailed(open.id, "provider_not_applied");
      }
      const current = requireTeamTarget(roster, targetUserId);
      assertCanManageTarget(actor.permissions, current);
      const refusal = lastAdminRefusal({ roster, targetUserId, action: "remove_role" });
      if (refusal) throw new ValidationError("user", refusal);

      await executeLifecycleWrite(scope, {
        action: "auth.user.staff_role_removed",
        targetRole: current.role,
        metadata: lifecycleMetadata({
          target: current,
          before: { state: current.state, role: current.role },
          after: { state: current.state, role: null },
        }),
        run: () => identity.removeStaffRole(orgId, targetUserId),
      });
      return current;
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
    const { orgId, targetUserId, actor, attempts, withOrgLock } = scope;

    const { removed } = await withOrgLock(orgId, async () => {
      const open = await resolveOpenAttempt(scope, "auth.user.mfa_reset");
      if (open?.status === "provider_applied") {
        // MFA audit metadata deliberately carries only the factor state, so read the current role for the cap
        // rather than trusting a retry by a lower-privileged actor against an admin target.
        const roster = await identity.listTeamUsers(orgId);
        const current = roster.find((entry) => entry.userId === targetUserId);
        if (current) assertCanManageTarget(actor.permissions, current);
        await finalizeProviderApplied(scope, open);
        const after = open.metadata?.after;
        const removed =
          after && typeof after === "object" && "removed" in after
            ? (after as { removed?: unknown }).removed === true
            : false;
        return { target: attemptTarget(open), removed };
      }

      const roster = await identity.listTeamUsers(orgId);
      const current = requireTeamTarget(roster, targetUserId);
      if (open?.status === "pending") {
        const before = open.metadata?.before;
        const beforeMfa =
          before && typeof before === "object" && "mfaEnrolled" in before
            ? (before as { mfaEnrolled?: unknown }).mfaEnrolled
            : undefined;
        if (current.mfaEnrolled === false) {
          const removed = beforeMfa === true;
          assertCanResumeAuthority(scope, open);
          const applied = await attempts.markProviderApplied(
            open.id,
            lifecycleMetadata({
              target: current,
              ...(typeof beforeMfa === "boolean" ? { before: { mfaEnrolled: beforeMfa } } : {}),
              extra: { factor: "totp" },
              after: { mfaEnrolled: false, removed },
            }),
          );
          await finalizeAttempt(scope, applied);
          return { target: current, removed };
        }
        if (current.mfaEnrolled === null) {
          // The provider outcome cannot be verified yet. Keep the intent pending; a later retry can finalize it
          // without re-running the reset and misreporting `removed` (D-021 P3).
          throw new ServiceUnavailableError(
            "MFA enrollment state could not be verified — retry the MFA reset",
            { userId: targetUserId },
          );
        }
        await attempts.markProviderFailed(open.id, "provider_not_applied");
      }
      assertCanManageTarget(actor.permissions, current);

      const before =
        typeof current.mfaEnrolled === "boolean"
          ? { before: { mfaEnrolled: current.mfaEnrolled } }
          : {};
      const result = await executeLifecycleWrite(scope, {
        action: "auth.user.mfa_reset",
        targetRole: current.role,
        // The public route stays `mfa/reset`; the row names the factor and the target's known prior state.
        metadata: lifecycleMetadata({
          target: current,
          ...before,
          extra: { factor: "totp" },
          after: { mfaEnrolled: false },
        }),
        run: () => identity.resetMfa(orgId, targetUserId),
        metadataAfter: (value) =>
          lifecycleMetadata({
            target: current,
            ...before,
            extra: { factor: "totp" },
            after: { mfaEnrolled: false, removed: value.removed },
          }),
      });
      return { target: current, removed: result.removed };
    });

    return ok(c, teamRouteTable.resetMfa.response.parse({ ok: true, removed }));
  });

  routes.post("/:orgId/users/:userId/password-reset", async (c) => {
    const scope = await requireLifecycleScope(c, deps);
    if (scope instanceof Response) return scope;
    const { orgId, targetUserId, actor, attempts, withOrgLock } = scope;

    // Settings/auth gate are resolved before the lock; only the IdP email lookup and code/mail remain inside.
    const { slug } = await identity.prepareAdminPasswordReset(orgId);

    await withOrgLock(orgId, async () => {
      const open = await resolveOpenAttempt(scope, "auth.user.password_reset_requested");
      if (open?.status === "provider_applied") {
        await finalizeProviderApplied(scope, open);
        return;
      }

      const roster = await identity.listTeamUsers(orgId);
      const current = requireTeamTarget(roster, targetUserId);
      if (open?.status === "pending") {
        // Password issue is at-least-once across a crash: there is no state to observe, so retry the provider path
        // and let the ZITADEL code/mail semantics replace a previous code.
        await attempts.markProviderFailed(open.id, "provider_not_applied");
      }
      assertCanManageTarget(actor.permissions, current);

      // Strict internal path on the same sender (auth config gate, slug, Noname reset link): the operator sees
      // a typed failure when the code/mail cannot be issued, and is audited as "requested" only on success.
      await executeLifecycleWrite(scope, {
        action: "auth.user.password_reset_requested",
        targetRole: current.role,
        metadata: lifecycleMetadata({
          target: current,
          before: { state: current.state, role: current.role },
          after: { state: current.state, role: current.role, passwordResetRequested: true },
        }),
        run: () => identity.requestAdminPasswordReset({ orgId, email: current.email, slug }),
      });
    });

    return ok(c, teamRouteTable.passwordReset.response.parse({ ok: true }));
  });

  routes.patch("/:orgId/users/:userId/profile", async (c) => {
    const scope = await requireLifecycleScope(c, deps);
    if (scope instanceof Response) return scope;
    const { orgId, targetUserId, actor, attempts, withOrgLock } = scope;

    const body = parseBody(
      teamProfileUpdateSchema.safeParse(await c.req.json()),
      "profile payload",
    );

    await withOrgLock(orgId, async () => {
      let open = await resolveOpenAttempt(scope, "auth.user.profile_updated");
      if (open?.status === "provider_applied") {
        const requestedMatches = recordedAfterValue(open, "displayName") === body.displayName;
        await finalizeProviderApplied(scope, open);
        if (requestedMatches) return;
        open = null;
      }

      const roster = await identity.listTeamUsers(orgId);
      const current = requireTeamTarget(roster, targetUserId);
      if (open?.status === "pending") {
        const recordedName = recordedAfterValue(open, "displayName");
        if (typeof recordedName === "string" && current.displayName === recordedName) {
          assertCanResumeAuthority(scope, open);
          const applied = await attempts.markProviderApplied(open.id, open.metadata ?? {});
          await finalizeAttempt(scope, applied);
          if (recordedName === body.displayName) return;
        } else {
          await attempts.markProviderFailed(open.id, "provider_not_applied");
        }
        open = null;
      }
      assertCanManageTarget(actor.permissions, current);

      await executeLifecycleWrite(scope, {
        action: "auth.user.profile_updated",
        targetRole: current.role,
        metadata: lifecycleMetadata({
          target: current,
          before: { displayName: current.displayName },
          after: { displayName: body.displayName },
        }),
        run: () => identity.updateProfile(orgId, targetUserId, { displayName: body.displayName }),
      });
    });

    return ok(c, teamRouteTable.updateProfile.response.parse({ ok: true }));
  });

  /**
   * Lift a ZITADEL `LOCKED` lockout (D-021 residual 7). `unlockUser` is not the inverse of deactivation:
   * lockout and suspension are different provider states, so only `LOCKED` may transition to active here.
   */
  routes.post("/:orgId/users/:userId/unlock", async (c) => {
    const scope = await requireLifecycleScope(c, deps);
    if (scope instanceof Response) return scope;
    const { orgId, targetUserId, actor, attempts, withOrgLock } = scope;

    await withOrgLock(orgId, async () => {
      const open = await resolveOpenAttempt(scope, "auth.user.unlocked");
      if (open?.status === "provider_applied") {
        await finalizeProviderApplied(scope, open);
        return;
      }

      const roster = await identity.listTeamUsers(orgId);
      const current = requireTeamTarget(roster, targetUserId);
      if (open?.status === "pending") {
        if (current.state === USER_STATE_ACTIVE) {
          assertCanResumeAuthority(scope, open);
          const applied = await attempts.markProviderApplied(open.id, open.metadata ?? {});
          await finalizeAttempt(scope, applied);
          return;
        }
        await attempts.markProviderFailed(open.id, "provider_not_applied");
      }
      assertCanManageTarget(actor.permissions, current);
      if (current.state === USER_STATE_ACTIVE) {
        throw new ConflictError("User is already active", { userId: targetUserId });
      }
      if (current.state !== USER_STATE_LOCKED) {
        throw new ConflictError(`User is not locked (${current.state})`, {
          userId: targetUserId,
          state: current.state,
        });
      }

      await executeLifecycleWrite(scope, {
        action: "auth.user.unlocked",
        targetRole: current.role,
        metadata: lifecycleMetadata({
          target: current,
          before: { state: current.state, role: current.role },
          after: { state: USER_STATE_ACTIVE, role: current.role },
        }),
        run: () => identity.unlockUser(orgId, targetUserId),
      });
    });

    return ok(c, teamRouteTable.unlock.response.parse({ ok: true }));
  });

  /**
   * The caller's own display-name edit (L59, ADMIN-ACCESS §5.3).
   *
   * A different authority from the manager route above: there is no `:userId` to point at someone else and no admin
   * capability — the target **is** the verified session user. It still uses the org lock and durable attempt protocol
   * so an audit-sink failure leaves the profile change recoverable; it reads no roster and applies no admin cap.
   * Email, username and password remain separate flows. The audit row names one person twice (actor = subject),
   * which is how `evidence.listAudit(org, "user", id)` finds a self action.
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
    const attempts = requireLifecycleAttempts(deps);
    const selfScope: LifecycleScope = {
      orgId,
      targetUserId: auth.userId,
      // Self-service has no admin capability and bypasses the target cap when the actor is the target.
      actor: { userId: auth.userId, permissions: [] },
      audit,
      attempts,
      withOrgLock: deps.withOrgLock,
      selfService: true,
    };
    const email =
      typeof auth.payload.email === "string" && auth.payload.email.trim()
        ? auth.payload.email
        : undefined;
    const target = email ? { userId: auth.userId, email } : { userId: auth.userId };

    await deps.withOrgLock(orgId, async () => {
      let open = await resolveOpenAttempt(selfScope, "auth.user.profile_updated");
      if (open?.status === "provider_applied") {
        const requestedMatches = recordedAfterValue(open, "displayName") === body.displayName;
        await finalizeProviderApplied(selfScope, open);
        if (requestedMatches) return;
        open = null;
      }
      if (open?.status === "pending") {
        const recordedName = recordedAfterValue(open, "displayName");
        const status =
          typeof recordedName === "string"
            ? await identity.getSessionStatus(orgId, auth.userId)
            : null;
        if (typeof recordedName === "string" && status?.displayName === recordedName) {
          assertCanResumeAuthority(selfScope, open);
          const applied = await attempts.markProviderApplied(open.id, open.metadata ?? {});
          await finalizeAttempt(selfScope, applied);
          if (recordedName === body.displayName) return;
        } else {
          await attempts.markProviderFailed(open.id, "provider_not_applied");
        }
        open = null;
      }

      await executeLifecycleWrite(selfScope, {
        action: "auth.user.profile_updated",
        targetRole: null,
        metadata: lifecycleMetadata({
          target,
          after: { displayName: body.displayName },
        }),
        run: () => identity.updateProfile(orgId, auth.userId, { displayName: body.displayName }),
      });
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
      // A profile photo is not an account-lifecycle change; a failed audit row is logged, not turned into a 503.
      noteSwallowed("auth.user.avatar-audit-best-effort", cause);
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
        noteSwallowed("auth.user.avatar-audit-best-effort-on-remove", cause);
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
