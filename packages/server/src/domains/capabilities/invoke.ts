import { randomUUID } from "node:crypto";
import type { ApiError } from "@noname/contracts";
import type { CapabilityContext } from "@noname/verticals";
import type { Context } from "hono";
import { cachedProjectRoles } from "../../kernel/auth/machine-authorizations";
import { requirePublicActor } from "../../kernel/auth/public-actor";
import { listProjectAuthorizations } from "../../kernel/auth/zitadel/authorizations";
import type { TenantSettingsService } from "../../kernel/documents/ports";
import { DomainError } from "../../kernel/errors/domain-error";
import { recordUnauditedCapabilityDenial } from "../../kernel/runtime/metrics";
import { zitadelProjectIdOrNull } from "../../kernel/runtime/zitadel-project-id";
import { getOrgId, getUserId } from "../../platform/org";
import { noteSwallowed } from "../../platform/swallowed";
import { denyUnless, grantProjectIdForOrg, verifiedUserId } from "../auth/http/middleware";
import {
  type CapabilityCallAudit,
  type CapabilityCallSurface,
  recordCapabilityCall,
} from "./audit";
import { type CapabilityIdempotencyStore, hashCapabilityRequest } from "./idempotency";
import type { CapabilityRegistry } from "./registry";

/**
 * One capability invocation, shared by every transport (F3).
 *
 * The HTTP `POST /api/capabilities/:capability` route used to own this sequence inline. The MCP
 * endpoint needs the *same* sequence — identity, org membership, publishable key or actor
 * permission, extension gate, resource authorization, command idempotency, the audit outcome — and
 * a second copy would be a second authorization implementation that can drift from the first. So
 * the sequence moved here; the routes keep their request parsing and result rendering.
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
  | { ok: true; result: unknown }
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

export type CapabilityInvocationDeps = {
  tenantSettings?: Pick<TenantSettingsService, "get">;
  idempotency?: CapabilityIdempotencyStore;
  isExtensionInstalled?: (orgId: string, extension: string) => Promise<boolean>;
  audit?: CapabilityCallAudit;
  /** Defaults to the org-scoped project-authorization lookup; tests inject a stub. */
  membership?: OrgMembership;
};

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
  surface: CapabilityCallSurface;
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

  const emit = (
    outcome: "allowed" | "denied" | "failed",
    status: number,
    reason?: string,
  ): Promise<void> =>
    recordCapabilityCall(deps.audit, {
      orgId,
      ...(actorId ? { actorId } : {}),
      capability: request.name,
      surface,
      outcome,
      status,
      requestId,
      ...(reason ? { reason } : {}),
    });

  /**
   * A denial for an identified actor is a chain row; a denial before identity is a counter.
   *
   * The audit chain takes a per-org advisory lock and links every row, and `/api/mcp` is public, so
   * writing pre-identity failures into it would let anyone append to a tenant's chain and add
   * inline latency. The sink is never awaited on the response path either way.
   */
  const deny = (
    status: 400 | 401 | 403 | 404 | 409 | 503,
    message: string,
    reason?: string,
  ): CapabilityInvocationResult => {
    if (actorId) void emit("denied", status, reason ?? message);
    else recordUnauditedCapabilityDenial(surface);
    return { ok: false, denial: { status, message, ...(reason ? { reason } : {}) } };
  };

  if (!resolved.ok) return deny(401, "Identity mismatch", "token and edge identity disagree");

  let definition: ReturnType<CapabilityRegistry["definition"]>;
  try {
    definition = registry.definition(request.name);
  } catch (cause) {
    noteSwallowed("capabilities.invoke#name", cause);
    return deny(400, "Invalid capability");
  }
  if (!definition) {
    return deny(404, "Capability not found", "unknown capability");
  }

  // P0: a token is bound to the organization the request resolved, not to the host it was sent to.
  if (actorId) {
    const membership = deps.membership ?? projectAuthorizationMembership;
    if (!(await membership(orgId, actorId))) {
      return deny(403, "Forbidden", "actor is not a member of the resolved organization");
    }
  }

  let publicActorAllowed = false;
  if (definition.publicAccess === "publishable-key" && !actorId) {
    const publicActor = deps.tenantSettings
      ? await requirePublicActor(c, orgId, deps.tenantSettings)
      : null;
    if (!publicActor) return deny(401, "Authentication required");
    publicActorAllowed = true;
  }
  if (!publicActorAllowed) {
    if (!definition.permission) return deny(403, "Capability policy is incomplete");
    const denied = await denyUnless(c, definition.permission);
    if (denied) {
      const parsed = await denialFromResponse(denied, "permission denied");
      if (actorId) void emit("denied", parsed.status, parsed.reason);
      return { ok: false, denial: parsed };
    }
  }

  if (definition.extension) {
    if (!deps.isExtensionInstalled) return deny(403, "Capability is unavailable");
    let installed = false;
    try {
      installed = await deps.isExtensionInstalled(orgId, definition.extension);
    } catch (cause) {
      noteSwallowed("capabilities.invoke#extension", cause);
      installed = false;
    }
    if (!installed) return deny(403, "Capability is unavailable");
  }

  // Credential first, then the command key: an anonymous caller without a publishable key is a 401,
  // not a 400 about a key rule it could not satisfy yet. Queries never need a key.
  let idempotencyKey = request.idempotencyKey?.trim() ?? "";
  if (idempotencyKey.length > 200) {
    return deny(400, "Idempotency-Key is too long", "idempotency key too long");
  }
  if (definition.kind === "command" && !idempotencyKey && request.deriveIdempotencyKey) {
    if (!actorId) {
      return deny(
        400,
        "Anonymous command calls require an explicit idempotency key",
        "derived idempotency key refused for anonymous caller",
      );
    }
    idempotencyKey = `mcp:${hashCapabilityRequest({
      orgId,
      actorId,
      capability: request.name,
      arguments: request.input,
    })}`;
  }
  if (definition.kind === "command" && !idempotencyKey) {
    return deny(400, "Idempotency-Key is required", "missing idempotency key");
  }

  const context: CapabilityContext = {
    orgId,
    actorId,
    requestId,
    idempotencyKey: idempotencyKey || requestId,
    clientAddress: c.req.header("x-client-address")?.trim() || undefined,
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
    if (!allowed) return deny(403, "Forbidden", "resource authorization failed");
  }

  const usesIdempotency = definition.kind === "command" && deps.idempotency !== undefined;
  if (definition.kind === "command" && !deps.idempotency) {
    return deny(503, "Command idempotency is unavailable");
  }
  // The hash covers the same payload the HTTP route hashed before this extraction — `{ input }`
  // wrapped — so an idempotency row written by the previous deploy still matches its retry (no
  // drain window, no version prefix).
  const requestHash = hashCapabilityRequest(
    actorId ? { body: { input: request.input }, actorId } : { input: request.input },
  );
  let claimToken: string | undefined;
  if (usesIdempotency && deps.idempotency) {
    const claim = await deps.idempotency.claim(orgId, request.name, idempotencyKey, requestHash);
    if (claim.kind === "replay") {
      void emit("allowed", 200);
      return { ok: true, result: claim.result };
    }
    if (claim.kind === "conflict") {
      return deny(409, "Idempotency-Key was already used for a different request");
    }
    if (claim.kind === "in_progress") {
      return deny(409, "A request with this Idempotency-Key is already in progress");
    }
    claimToken = claim.claimToken;
  }

  try {
    const result = await definition.handler(request.input, context);
    if (usesIdempotency && claimToken && deps.idempotency) {
      await deps.idempotency.complete(orgId, request.name, idempotencyKey, claimToken, result);
    }
    void emit("allowed", 200);
    return { ok: true, result };
  } catch (cause) {
    if (usesIdempotency && claimToken && deps.idempotency) {
      await deps.idempotency.fail(orgId, request.name, idempotencyKey, claimToken, {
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
    if (actorId) {
      void emit(
        "failed",
        answeredStatus,
        cause instanceof Error ? cause.message : "Capability failed",
      );
    } else {
      recordUnauditedCapabilityDenial(surface);
    }
    throw cause;
  }
}
