import { randomUUID } from "node:crypto";
import {
  expandPermissionsFromKeys,
  permissionsForServiceRoles,
  verticalPermissionsForRoleKeys,
} from "@noname/auth";
import type { ApiError } from "@noname/contracts";
import type { CapabilityActor, CapabilityContext, CapabilityRun } from "@noname/verticals";
import type { Context } from "hono";
import { requirePublicActor } from "../../kernel/auth/public-actor";
import { cachedProjectRoles } from "../../kernel/auth/service-authorizations";
import { listProjectAuthorizations } from "../../kernel/auth/zitadel/authorizations";
import type { TenantSettingsService } from "../../kernel/documents/ports";
import { DomainError } from "../../kernel/errors/domain-error";
import { recordUnauditedCapabilityDenial } from "../../kernel/runtime/metrics";
import { zitadelProjectIdOrNull } from "../../kernel/runtime/zitadel-project-id";
import { getOrgId, getUserId } from "../../platform/org";
import { noteSwallowed } from "../../platform/swallowed";
import { denyUnless, grantProjectIdForOrg, verifiedUserId } from "../auth/http/middleware";
import type { LiveRevocationCheck, RunCapabilityDecision } from "../run-tree";
import {
  type CapabilityCallAudit,
  type CapabilityCallSurface,
  recordCapabilityCall,
} from "./audit";
import { type CapabilityIdempotencyStore, hashCapabilityRequest } from "./idempotency";
import type { CapabilityDefinition, CapabilityRegistry } from "./registry";

/**
 * One capability invocation, shared by every transport (F3).
 *
 * The HTTP `POST /api/capabilities/:capability` route used to own this sequence inline. The MCP
 * endpoint needs the *same* sequence — identity, org membership, publishable key or actor
 * permission, extension gate, resource authorization, command idempotency, the audit outcome — and
 * a second copy would be a second authorization implementation that can drift from the first. So
 * the sequence moved here; the routes keep their request parsing and result rendering.
 *
 * AR-B1 adds the internal run seam (`invokeCapabilityForRun`): an agent/workflow step passes the
 * prepared actor and run-tree position, and the same policy tail (extension, idempotency, resource
 * authorization, handler, audit) runs with the run authority check in place of the HTTP
 * permission guard. Authorization is still one implementation per layer, never re-declared.
 *
 * A denial is a typed value, not a Hono response: each transport renders it in its own protocol
 * (the HTTP envelope or a JSON-RPC error) while the decision, and the status it answers with, stay
 * one implementation.
 */
export type CapabilityDenial = {
  /** The HTTP status the decision answers with. */
  status: number;
  message: string;
  /** Why the call was denied, for the audit row — never sent to the caller verbatim. */
  reason?: string;
  /** Envelope code when the caller-facing error carries one. */
  code?: ApiError["code"];
};

export type CapabilityInvocationResult =
  | { ok: true; result: unknown; idempotencyKey?: string }
  | { ok: false; denial: CapabilityDenial };

/** Is this actor a member of this resolved organization? Injected so tests need no IdP. */
export type OrgMembership = (orgId: string, actorId: string) => Promise<boolean>;

/**
 * Default membership check: the actor's project authorizations **in the resolved org**, the same
 * org-scoped lookup the service-account guard uses.
 *
 * This is what binds a token to the tenant rather than to whatever host it was sent to: the IdP
 * organization is the app tenant, and the authorization rows are filtered by both project and
 * organization, so a valid token for tenant A has no row in tenant B and is refused. Fails closed:
 * a lookup error is not membership.
 */
export const projectAuthorizationMembership: OrgMembership = async (orgId, actorId) => {
  const projectId = zitadelProjectIdOrNull() ?? undefined;
  const grantProjectId = grantProjectIdForOrg(orgId, projectId);
  if (!orgId || !actorId || !grantProjectId) return false;
  try {
    const roles = await cachedProjectRoles(
      listProjectAuthorizations,
      orgId,
      grantProjectId,
      actorId,
    );
    return roles.length > 0;
  } catch (cause) {
    noteSwallowed("capabilities.invoke#membership", cause);
    return false;
  }
};

/**
 * The run authority read (AR-A1 `checkRunCapability`). Required by the internal run seam: an
 * invocation with no run-authority dependency is refused, never run on the snapshot-free path.
 */
export type CapabilityRunAuthority = (input: {
  orgId: string;
  runId: string;
  capability: string;
  liveCheck?: LiveRevocationCheck;
}) => Promise<RunCapabilityDecision>;

/** Live current-permission read used as the run-tree revocation hook for a delegating user. */
export type CapabilityCurrentPermissions = (
  orgId: string,
  actor: CapabilityActor,
) => Promise<readonly string[]>;

/**
 * Default live permission read: the user's current ZITADEL project roles in this org, expanded with
 * the same role→permission rules the request guard uses (core + service + vertical roles).
 *
 * It deliberately throws on a lookup failure so `checkRunCapability` maps it to
 * `revocation_check_failed` and fails closed; it never returns "no roles" for an outage.
 */
export const projectAuthorizationPermissions: CapabilityCurrentPermissions = async (
  orgId,
  actor,
) => {
  if (!actor.userId) return [];
  const projectId = zitadelProjectIdOrNull() ?? undefined;
  const grantProjectId = grantProjectIdForOrg(orgId, projectId);
  if (!grantProjectId) return [];
  const roles = await cachedProjectRoles(
    listProjectAuthorizations,
    orgId,
    grantProjectId,
    actor.userId,
  );
  return [
    ...new Set([
      ...expandPermissionsFromKeys(roles),
      ...permissionsForServiceRoles(roles),
      ...verticalPermissionsForRoleKeys(roles),
    ]),
  ];
};

export type CapabilityInvocationDeps = {
  tenantSettings?: Pick<TenantSettingsService, "get">;
  idempotency?: CapabilityIdempotencyStore;
  isExtensionInstalled?: (orgId: string, extension: string) => Promise<boolean>;
  audit?: CapabilityCallAudit;
  /** Defaults to the org-scoped project-authorization lookup; tests inject a stub. */
  membership?: OrgMembership;
  /**
   * Internal seed safety: the shared run authority read. Absent, `invokeCapabilityForRun` denies
   * (503) rather than executing without an authority check.
   */
  runAuthority?: CapabilityRunAuthority;
  /** Internal seam: live current-permission read; defaults to the ZITADEL role lookup. */
  currentPermissions?: CapabilityCurrentPermissions;
};

/**
 * AR-C1: the live revocation hook used by `invokeCapabilityForRun` and by the native loop's
 * pre-model grant check. One implementation so "the next tool call sees a revoked grant" and
 * "the next model call sees it" cannot disagree about the stored run's actor or permission.
 */
export function capabilityLiveCheck(
  orgId: string,
  requiredPermission: string,
  deps: Pick<CapabilityInvocationDeps, "currentPermissions"> = {},
): LiveRevocationCheck {
  return async (input) => {
    // Use the stored run's actor for the lookup (not the caller-supplied context): a system/agent
    // run with no delegating user has only its grant/snapshot; a user's current permissions are
    // re-read from the IdP so revocation is effective on the next step (bounded by the role cache).
    const userId = input.run.actorUserId ?? undefined;
    if (!userId) return true;
    const permissions = await (deps.currentPermissions ?? projectAuthorizationPermissions)(orgId, {
      userId,
      ...(input.run.actorAgentKind
        ? {
            agent: {
              kind: input.run.actorAgentKind,
              id: input.run.actorAgentId ?? undefined,
            },
          }
        : {}),
      ...(input.run.grantId ? { grantId: input.run.grantId } : {}),
      channel: input.run.channel,
    });
    return permissions.includes(requiredPermission);
  };
}

export type CapabilityInvocationRequest = {
  /** The capability name exactly as the registry holds it. */
  name: string;
  /** The capability input (already unwrapped from the transport's envelope). */
  input: unknown;
  requestId: string;
  /**
   * The idempotency key the caller supplied, if any. A command requires one, either from the
   * transport (`Idempotency-Key`, `_meta`) or derived below when the transport allows derivation.
   */
  idempotencyKey?: string;
  /**
   * Whether this transport lets the server derive a command key from the request content (MCP does;
   * HTTP requires the client's header). An anonymous caller never gets a derived key: two anonymous
   * requests with identical content are two callers, and replaying one into the other would return
   * another caller's result.
   */
  deriveIdempotencyKey?: boolean;
  /** Which transport is calling — recorded in the audit event, never in the policy decision. */
  surface: "http" | "mcp";
};

/**
 * A prepared internal invocation (AR-B1). The caller supplies the run/actor context it already
 * resolved from the shared run tree; the seam still reads the stored run, re-checks the live user
 * permission and refuses a context that does not match that row.
 */
export type CapabilityRunInvocationRequest = {
  orgId: string;
  actor: CapabilityActor;
  run: CapabilityRun;
  name: string;
  input: unknown;
  requestId: string;
  idempotencyKey?: string;
  deriveIdempotencyKey?: boolean;
  /**
   * The transport that owns the request (AR-B3). Internal agent/workflow calls keep `internal`; an external
   * connection's MCP call records `mcp`, so audit can distinguish the external surface without changing policy.
   */
  surface?: "internal" | "mcp";
};

/** Read the message a guard answered with, for the typed denial and the audit row. */
async function denialFromResponse(response: Response, reason: string): Promise<CapabilityDenial> {
  let message = response.status === 401 ? "Authentication required" : "Forbidden";
  try {
    const body = (await response.clone().json()) as { error?: unknown };
    if (typeof body.error === "string" && body.error.trim()) message = body.error;
  } catch (cause) {
    noteSwallowed("capabilities.invoke#denial-body", cause);
  }
  return { status: response.status, message, reason };
}

/**
 * The actor, resolved once for both transports.
 *
 * The verified token subject wins; the edge-signed `x-user-id` is the fallback for a direct/dev
 * call. When both are present they must agree — a signed edge header that names a different actor
 * than the bearer is a mismatch, not a preference.
 */
async function resolveActor(c: Context): Promise<{ ok: true; actorId?: string } | { ok: false }> {
  const verified = await verifiedUserId(c);
  const edgeActorId = getUserId(c)?.trim() || undefined;
  if (verified && edgeActorId && verified !== edgeActorId) return { ok: false };
  return { ok: true, actorId: verified ?? edgeActorId };
}

type InvocationScope = {
  orgId: string;
  requestId: string;
  surface: CapabilityCallSurface;
  actorId?: string;
  actor: CapabilityActor;
  run?: CapabilityRun;
  clientAddress?: string;
  deps: CapabilityInvocationDeps;
  /** Internal service-to-service calls always have an attributable identity (actor or run). */
  auditWithoutActorId: boolean;
};

async function emitOutcome(
  scope: InvocationScope,
  capability: string,
  outcome: "allowed" | "denied" | "failed",
  status: number,
  reason?: string,
): Promise<void> {
  await recordCapabilityCall(scope.deps.audit, {
    orgId: scope.orgId,
    ...(scope.actorId ? { actorId: scope.actorId } : {}),
    capability,
    surface: scope.surface,
    outcome,
    status,
    requestId: scope.requestId,
    actor: scope.actor,
    ...(scope.run ? { run: scope.run } : {}),
    ...(reason ? { reason } : {}),
  });
}

function deny(
  scope: InvocationScope,
  capability: string,
  status: number,
  message: string,
  reason?: string,
): CapabilityInvocationResult {
  // The audit chain takes a per-org advisory lock and links every row, and `/api/mcp` is public, so
  // pre-identity failures on the external transports are counted, never written to the chain. An
  // internal call is server-controlled and always attributed to its actor/run.
  const identified = scope.actorId !== undefined || scope.auditWithoutActorId;
  if (identified) {
    void emitOutcome(scope, capability, "denied", status, reason ?? message);
  } else if (scope.surface !== "internal") {
    recordUnauditedCapabilityDenial(scope.surface);
  }
  return { ok: false, denial: { status, message, ...(reason ? { reason } : {}) } };
}

function actorForTransport(surface: "http" | "mcp", actorId?: string): CapabilityActor {
  return actorId ? { userId: actorId, channel: surface } : { public: true, channel: surface };
}

function resolveDefinition(
  scope: InvocationScope,
  registry: CapabilityRegistry,
  name: string,
): { definition: CapabilityDefinition } | { denial: CapabilityInvocationResult } {
  let definition: CapabilityDefinition | undefined;
  try {
    definition = registry.definition(name);
  } catch (cause) {
    noteSwallowed("capabilities.invoke#name", cause);
    return { denial: deny(scope, name, 400, "Invalid capability") };
  }
  if (!definition) {
    return { denial: deny(scope, name, 404, "Capability not found", "unknown capability") };
  }
  return { definition };
}

function matchesStoredRun(
  request: CapabilityRunInvocationRequest,
  run: {
    id: string;
    orgId: string;
    rootRunId: string;
    parentRunId: string | null;
    depth: number;
    actorUserId: string | null;
    actorAgentKind: string | null;
    actorAgentId: string | null;
    grantId: string | null;
    channel: string;
  },
): boolean {
  const actor = request.actor;
  const position = request.run;
  if (run.id !== position.runId || run.orgId !== request.orgId) return false;
  if (run.rootRunId !== position.rootRunId) return false;
  if ((run.parentRunId ?? undefined) !== position.parentRunId) return false;
  if (run.depth !== position.depth) return false;
  if ((run.actorUserId ?? undefined) !== actor.userId) return false;
  if (run.channel !== actor.channel) return false;
  if ((run.grantId ?? undefined) !== actor.grantId) return false;
  // `run_refs` has no scopes column: until B3 binds a connection grant, scopes are caller-supplied
  // and `invokeCapabilityForRun` refuses a non-empty value (fail closed); the idempotency hash also
  // includes them for the day they are bound to a stored grant.
  const storedKind = run.actorAgentKind ?? undefined;
  const storedId = run.actorAgentId ?? undefined;
  if (storedKind !== actor.agent?.kind) return false;
  if (storedId !== actor.agent?.id) return false;
  return true;
}

type ExecuteRequest = {
  name: string;
  input: unknown;
  idempotencyKey?: string;
  deriveIdempotencyKey?: boolean;
  deriveKey?: (input: {
    orgId: string;
    actorId?: string;
    actor: CapabilityActor;
    run?: CapabilityRun;
    capability: string;
    arguments: unknown;
  }) => string | null;
};

/**
 * The policy tail every transport shares: extension gate, idempotency, resource authorization,
 * handler execution, result completion and audit. The only inputs that differ are the already
 * authorised actor/run and how a command key is derived.
 */
async function executeCapability(
  scope: InvocationScope,
  definition: CapabilityDefinition,
  request: ExecuteRequest,
): Promise<CapabilityInvocationResult> {
  const name = request.name;
  if (definition.extension) {
    if (!scope.deps.isExtensionInstalled)
      return deny(scope, name, 403, "Capability is unavailable");
    let installed = false;
    try {
      installed = await scope.deps.isExtensionInstalled(scope.orgId, definition.extension);
    } catch (cause) {
      noteSwallowed("capabilities.invoke#extension", cause);
      installed = false;
    }
    if (!installed) return deny(scope, name, 403, "Capability is unavailable");
  }

  // Credential first, then the command key: an anonymous caller without a publishable key is a 401,
  // not a 400 about a key rule it could not satisfy yet. Queries never need a key.
  let idempotencyKey = request.idempotencyKey?.trim() ?? "";
  if (idempotencyKey.length > 200) {
    return deny(scope, name, 400, "Idempotency-Key is too long", "idempotency key too long");
  }
  if (definition.kind === "command" && !idempotencyKey && request.deriveIdempotencyKey) {
    const derived =
      scope.actorId || scope.surface === "internal"
        ? request.deriveKey?.({
            orgId: scope.orgId,
            ...(scope.actorId ? { actorId: scope.actorId } : {}),
            actor: scope.actor,
            ...(scope.run ? { run: scope.run } : {}),
            capability: name,
            arguments: request.input,
          })
        : null;
    if (!derived) {
      return deny(
        scope,
        name,
        400,
        "Anonymous command calls require an explicit idempotency key",
        "derived idempotency key refused for anonymous caller",
      );
    }
    idempotencyKey = derived;
  }
  if (definition.kind === "command" && !idempotencyKey) {
    return deny(scope, name, 400, "Idempotency-Key is required", "missing idempotency key");
  }

  const context: CapabilityContext = {
    orgId: scope.orgId,
    actorId: scope.actorId,
    requestId: scope.requestId,
    idempotencyKey: idempotencyKey || scope.requestId,
    clientAddress: scope.clientAddress,
    actor: scope.actor,
    ...(scope.run ? { run: scope.run } : {}),
  };
  if (definition.authorize) {
    let allowed = false;
    try {
      allowed = await definition.authorize(request.input, context);
    } catch (cause) {
      noteSwallowed("capabilities.invoke", cause);
      allowed = false;
    }
    // A resource that does not belong to the caller is a forbidden capability call, not a missing
    // protocol parameter: answer 403 with a message that does not disclose whether the row exists.
    if (!allowed) return deny(scope, name, 403, "Forbidden", "resource authorization failed");
  }

  const usesIdempotency = definition.kind === "command" && scope.deps.idempotency !== undefined;
  if (definition.kind === "command" && !scope.deps.idempotency) {
    return deny(scope, name, 503, "Command idempotency is unavailable");
  }
  // The hash covers the same payload the HTTP route hashed before this extraction — `{ input }`
  // wrapped — so an idempotency row written by the previous deploy still matches its retry (no
  // drain window, no version prefix). The internal seam additionally binds the hash to the run and
  // actor context, so the same key in another run is a conflict, never a replay of its result.
  const requestHash = scope.run
    ? hashCapabilityRequest({
        body: { input: request.input },
        ...(scope.actorId ? { actorId: scope.actorId } : {}),
        actor: {
          userId: scope.actor.userId,
          public: scope.actor.public,
          agent: scope.actor.agent,
          grantId: scope.actor.grantId,
          scopes: scope.actor.scopes,
          channel: scope.actor.channel,
        },
        run: scope.run,
      })
    : hashCapabilityRequest(
        scope.actorId
          ? { body: { input: request.input }, actorId: scope.actorId }
          : { input: request.input },
      );
  let claimToken: string | undefined;
  if (usesIdempotency && scope.deps.idempotency) {
    const claim = await scope.deps.idempotency.claim(
      scope.orgId,
      name,
      idempotencyKey,
      requestHash,
    );
    if (claim.kind === "replay") {
      void emitOutcome(scope, name, "allowed", 200);
      return {
        ok: true,
        result: claim.result,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      };
    }
    if (claim.kind === "conflict") {
      return deny(scope, name, 409, "Idempotency-Key was already used for a different request");
    }
    if (claim.kind === "in_progress") {
      return deny(scope, name, 409, "A request with this Idempotency-Key is already in progress");
    }
    claimToken = claim.claimToken;
  }

  try {
    const result = await definition.handler(request.input, context);
    if (usesIdempotency && claimToken && scope.deps.idempotency) {
      await scope.deps.idempotency.complete(scope.orgId, name, idempotencyKey, claimToken, result);
    }
    void emitOutcome(scope, name, "allowed", 200);
    return { ok: true, result, ...(idempotencyKey ? { idempotencyKey } : {}) };
  } catch (cause) {
    if (usesIdempotency && claimToken && scope.deps.idempotency) {
      await scope.deps.idempotency.fail(scope.orgId, name, idempotencyKey, claimToken, {
        message: cause instanceof Error ? cause.message : "Capability failed",
        status:
          typeof cause === "object" && cause !== null && "httpStatus" in cause
            ? Number((cause as { httpStatus?: unknown }).httpStatus)
            : undefined,
      });
    }
    // The audit records the status the caller will be answered with, not a blanket 500: a
    // validation failure is a 400 the domain chose, and the trail should say so.
    const answeredStatus = cause instanceof DomainError ? cause.httpStatus : 500;
    const reason = cause instanceof Error ? cause.message : "Capability failed";
    if (scope.actorId !== undefined || scope.auditWithoutActorId) {
      void emitOutcome(scope, name, "failed", answeredStatus, reason);
    } else if (scope.surface !== "internal") {
      recordUnauditedCapabilityDenial(scope.surface);
    }
    throw cause;
  }
}

export async function invokeCapability(
  c: Context,
  registry: CapabilityRegistry,
  request: CapabilityInvocationRequest,
  deps: CapabilityInvocationDeps = {},
): Promise<CapabilityInvocationResult> {
  const orgId = getOrgId(c);
  const requestId = request.requestId.trim() || randomUUID();
  const surface = request.surface;

  const resolved = await resolveActor(c);
  const actorId = resolved.ok ? resolved.actorId : undefined;
  const scope: InvocationScope = {
    orgId,
    requestId,
    surface,
    actorId,
    actor: actorForTransport(surface, actorId),
    clientAddress: c.req.header("x-client-address")?.trim() || undefined,
    deps,
    auditWithoutActorId: false,
  };

  if (!resolved.ok) {
    return deny(scope, request.name, 401, "Identity mismatch", "token and edge identity disagree");
  }

  const found = resolveDefinition(scope, registry, request.name);
  if ("denial" in found) return found.denial;
  const definition = found.definition;

  // P0: a token is bound to the organization the request resolved, not to the host it was sent to.
  if (actorId) {
    const membership = deps.membership ?? projectAuthorizationMembership;
    if (!(await membership(orgId, actorId))) {
      return deny(
        scope,
        request.name,
        403,
        "Forbidden",
        "actor is not a member of the resolved organization",
      );
    }
  }

  let publicActorAllowed = false;
  if (definition.publicAccess === "publishable-key" && !actorId) {
    const publicActor = deps.tenantSettings
      ? await requirePublicActor(c, orgId, deps.tenantSettings)
      : null;
    if (!publicActor) return deny(scope, request.name, 401, "Authentication required");
    publicActorAllowed = true;
  }
  if (!publicActorAllowed) {
    if (!definition.permission)
      return deny(scope, request.name, 403, "Capability policy is incomplete");
    const denied = await denyUnless(c, definition.permission);
    if (denied) {
      const parsed = await denialFromResponse(denied, "permission denied");
      return deny(scope, request.name, parsed.status, parsed.message, parsed.reason);
    }
  }

  return executeCapability(scope, definition, {
    name: request.name,
    input: request.input,
    idempotencyKey: request.idempotencyKey,
    deriveIdempotencyKey: request.deriveIdempotencyKey,
    deriveKey: ({ orgId: targetOrg, actorId: targetActor, capability, arguments: args }) =>
      targetActor
        ? `mcp:${hashCapabilityRequest({
            orgId: targetOrg,
            actorId: targetActor,
            capability,
            arguments: args,
          })}`
        : null,
  });
}

/**
 * The internal run/actor seam (AR-B1).
 *
 * Agents and workflow steps invoke capabilities through this function; it is still `invokeCapability`
 * in policy (one extension gate, one idempotency store, one resource check, one audit sink). The
 * run's stored snapshot is the ceiling and the actor's current permission is re-read as the
 * revocation hook, so losing access takes effect on the next call. A missing run-authority
 * dependency, a failed lookup or a context/row mismatch all deny.
 */
export async function invokeCapabilityForRun(
  registry: CapabilityRegistry,
  request: CapabilityRunInvocationRequest,
  deps: CapabilityInvocationDeps = {},
): Promise<CapabilityInvocationResult> {
  const requestId = request.requestId.trim() || randomUUID();
  const scope: InvocationScope = {
    orgId: request.orgId,
    requestId,
    surface: request.surface ?? "internal",
    actorId: request.actor.userId,
    actor: request.actor,
    run: request.run,
    deps,
    auditWithoutActorId: true,
  };

  if (request.actor.scopes && request.actor.scopes.length > 0) {
    return deny(
      scope,
      request.name,
      403,
      "Forbidden",
      "capability scopes are not bound to a stored grant",
    );
  }

  const found = resolveDefinition(scope, registry, request.name);
  if ("denial" in found) return found.denial;
  const definition = found.definition;

  if (!deps.runAuthority) {
    return deny(
      scope,
      request.name,
      503,
      "Capability run authority is unavailable",
      "run authority not configured",
    );
  }
  if (request.actor.public) {
    return deny(scope, request.name, 403, "Forbidden", "public actor is not valid for a run");
  }
  if (!definition.permission) {
    return deny(scope, request.name, 403, "Capability policy is incomplete");
  }
  const requiredPermission = definition.permission;
  const liveCheck: LiveRevocationCheck = capabilityLiveCheck(
    request.orgId,
    requiredPermission,
    deps,
  );

  let decision: RunCapabilityDecision;
  try {
    decision = await deps.runAuthority({
      orgId: request.orgId,
      runId: request.run.runId,
      capability: request.name,
      liveCheck,
    });
  } catch (cause) {
    noteSwallowed("capabilities.invoke#run-authority", cause);
    return deny(
      scope,
      request.name,
      503,
      "Capability run authority is unavailable",
      "run authority lookup failed",
    );
  }
  if (!decision.allowed) {
    if (decision.reason === "run_not_found") {
      return deny(scope, request.name, 404, "Run not found", decision.reason);
    }
    if (decision.reason === "revocation_check_failed") {
      return deny(
        scope,
        request.name,
        503,
        "Capability authorization is unavailable",
        decision.reason,
      );
    }
    return deny(scope, request.name, 403, "Forbidden", decision.reason);
  }
  if (!matchesStoredRun(request, decision.run)) {
    return deny(scope, request.name, 403, "Forbidden", "run context does not match the stored run");
  }

  return executeCapability(scope, definition, {
    name: request.name,
    input: request.input,
    idempotencyKey: request.idempotencyKey,
    deriveIdempotencyKey: request.deriveIdempotencyKey,
    deriveKey: ({ orgId, actorId, actor, run, capability, arguments: args }) => {
      const actorKey =
        actorId ?? (actor.agent ? `${actor.agent.kind}:${actor.agent.id ?? ""}` : "system");
      return `${scope.surface}:${hashCapabilityRequest({
        orgId,
        actor: actorKey,
        scopes: actor.scopes ?? [],
        runId: run?.runId ?? null,
        capability,
        arguments: args,
      })}`;
    },
  });
}

// Preserved for callers that only need the actor-resolution helper in tests.
export type { CapabilityContext };
