import { randomUUID } from "node:crypto";
import type { CapabilityContext } from "@noname/verticals";
import type { Context } from "hono";
import { requirePublicActor } from "../../kernel/auth/public-actor";
import type { TenantSettingsService } from "../../kernel/documents/ports";
import { error } from "../../kernel/http/respond";
import { getOrgId, getUserId } from "../../platform/org";
import { noteSwallowed } from "../../platform/swallowed";
import { denyUnless } from "../auth/http/middleware";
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
 * endpoint needs the *same* sequence — publishable key or actor permission, extension gate,
 * resource authorization, command idempotency, the audit outcome — and a second copy would be a
 * second authorization implementation that can drift from the first. So the sequence moved here,
 * the route kept its request parsing, and `tools/call` calls this function with the tool's
 * arguments.
 *
 * A denial is a `Response` from this function, not a thrown error: the HTTP route returns it
 * verbatim, and the MCP transport reads its status and message to build a JSON-RPC error. That is
 * what makes "denied is a protocol error, not a 200" a property of one decision rather than of
 * two surfaces.
 */
export type CapabilityInvocationResult =
  | { ok: true; result: unknown }
  | { ok: false; denial: Response };

export type CapabilityInvocationDeps = {
  tenantSettings?: Pick<TenantSettingsService, "get">;
  idempotency?: CapabilityIdempotencyStore;
  isExtensionInstalled?: (orgId: string, extension: string) => Promise<boolean>;
  audit?: CapabilityCallAudit;
};

export type CapabilityInvocationRequest = {
  /** The capability name exactly as the registry holds it. */
  name: string;
  /** The capability input (already unwrapped from the transport's envelope). */
  input: unknown;
  requestId: string;
  /**
   * The idempotency key the transport resolved. Commands require one; queries do not use it but
   * keep it in the context for tracing (the HTTP route passes its request id when no header was
   * sent, and MCP derives one from the request content).
   */
  idempotencyKey: string;
  /** Which transport is calling — recorded in the audit event, never in the policy decision. */
  surface: CapabilityCallSurface;
};

export async function invokeCapability(
  c: Context,
  registry: CapabilityRegistry,
  request: CapabilityInvocationRequest,
  deps: CapabilityInvocationDeps = {},
): Promise<CapabilityInvocationResult> {
  const orgId = getOrgId(c);
  const actorId = getUserId(c)?.trim() || undefined;
  const requestId = request.requestId.trim() || randomUUID();
  const surface = request.surface;

  // One event shape for every outcome: the two transports cannot record different facts because
  // neither decides what is recorded (F3).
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

  const deny = async (
    status: 400 | 401 | 403 | 404 | 409 | 503,
    message: string,
    reason?: string,
  ): Promise<CapabilityInvocationResult> => {
    await emit("denied", status, reason ?? message);
    return { ok: false, denial: error(c, message, status) };
  };

  let definition: ReturnType<CapabilityRegistry["definition"]>;
  try {
    definition = registry.definition(request.name);
  } catch (cause) {
    noteSwallowed("capabilities.invoke#name", cause);
    return deny(400, "Invalid capability");
  }
  if (!definition) return deny(404, "Capability not found", "unknown capability");

  const idempotencyKey = request.idempotencyKey.trim();
  if (definition.kind === "command" && !idempotencyKey) {
    return deny(400, "Idempotency-Key is required", "missing idempotency key");
  }
  if (idempotencyKey.length > 200) {
    return deny(400, "Idempotency-Key is too long", "idempotency key too long");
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
      await emit("denied", denied.status, "permission denied");
      return { ok: false, denial: denied };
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
    if (!allowed) return deny(404, "Resource not found", "resource authorization failed");
  }

  const usesIdempotency = definition.kind === "command" && deps.idempotency !== undefined;
  if (definition.kind === "command" && !deps.idempotency) {
    return deny(503, "Command idempotency is unavailable");
  }
  const requestHash = hashCapabilityRequest(
    actorId ? { body: request.input, actorId } : request.input,
  );
  let claimToken: string | undefined;
  if (usesIdempotency && deps.idempotency) {
    const claim = await deps.idempotency.claim(orgId, request.name, idempotencyKey, requestHash);
    if (claim.kind === "replay") {
      await emit("allowed", 200);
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
    await emit("allowed", 200);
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
    await emit("failed", 500, cause instanceof Error ? cause.message : "Capability failed");
    throw cause;
  }
}
