import type { CapabilityActor, CapabilityRun } from "@noname/verticals";
import { noteSwallowed } from "../../platform/swallowed";

/**
 * The audit seam every capability call goes through (F3).
 *
 * The HTTP capability route and the MCP `tools/call` route are two transports over one
 * invocation (`invokeCapability`), and that invocation reports its outcome here. The point is
 * parity by construction: an authorization decision cannot be recorded by one surface and not the
 * other, because neither surface decides what is recorded — the shared invocation does.
 *
 * Rows exist for **identified** actors; a denial before identity is counted in
 * `recordUnauditedCapabilityDenial` instead. The chain takes a per-org advisory lock and links every
 * row, and `/api/mcp` is public — writing pre-identity failures into it would let anyone append to a
 * tenant's chain and add inline latency to the response. A failing audit write is counted, never
 * allowed to fail the call it describes: a checkout that completed must not be reported as failed
 * because its audit row could not be written.
 */
export type CapabilityCallSurface = "http" | "mcp" | "internal";

export type CapabilityCallOutcome = "allowed" | "denied" | "failed";

export type CapabilityCallAuditEvent = {
  orgId: string;
  actorId?: string;
  capability: string;
  surface: CapabilityCallSurface;
  outcome: CapabilityCallOutcome;
  /** The response status the surface answered with (200 for an allowed call). */
  status: number;
  requestId: string;
  /** Why the call was denied or failed; absent for an allowed call. */
  reason?: string;
  /** AR-B1 attribution: the actor and run the invocation was prepared with. */
  actor?: CapabilityActor;
  run?: CapabilityRun;
};

export type CapabilityCallAudit = (event: CapabilityCallAuditEvent) => Promise<void> | void;

/**
 * Record one capability outcome, isolating the sink's failure from the call's result.
 *
 * The caller does not await this on the response path (see `invokeCapability`): an evidence write
 * takes a per-org chain lock, and a UI call must not pay it before it can answer. A sink that is
 * absent is reported by the transport's registration (in production), not here — this seam is
 * called per request and a log line per call would be noise.
 */
export async function recordCapabilityCall(
  audit: CapabilityCallAudit | undefined,
  event: CapabilityCallAuditEvent,
): Promise<void> {
  if (!audit) return;
  try {
    await audit(event);
  } catch (cause) {
    noteSwallowed("capabilities.audit", cause);
  }
}

/** The subset of `EvidenceService.audit` the capability lane needs — structural, so no domain import. */
export type CapabilityAuditWriter = (input: {
  orgId: string;
  action: string;
  actorType: "user" | "service" | "provider" | "system";
  actorId?: string;
  subjectType: string;
  subjectId: string;
  reason?: string;
  metadata?: Record<string, unknown>;
  occurredAt?: Date;
  correlationId?: string;
}) => Promise<unknown>;

/**
 * Adapt an evidence writer (in composition: `evidence.service.audit`) into a capability sink.
 *
 * One action — `capability.call` — with the outcome in metadata, rather than one action per
 * outcome: `listAudit({actionPrefix: "capability."})` finds every capability call in the chain,
 * and a new outcome does not need a new action name in the verifier.
 */
export function createEvidenceCapabilityAudit(write: CapabilityAuditWriter): CapabilityCallAudit {
  return async (event) => {
    await write({
      orgId: event.orgId,
      action: "capability.call",
      actorType: event.actorId ? "user" : "system",
      ...(event.actorId ? { actorId: event.actorId } : {}),
      subjectType: "capability",
      subjectId: event.capability,
      ...(event.reason ? { reason: event.reason } : {}),
      metadata: {
        surface: event.surface,
        outcome: event.outcome,
        status: event.status,
        ...(event.actor ? { actor: event.actor } : {}),
        ...(event.actor?.agent?.kind === "external"
          ? {
              connectionId: event.actor.agent.id,
              userId: event.actor.userId ?? event.actorId,
              channel: event.actor.channel,
            }
          : {}),
        ...(event.run ? { run: event.run } : {}),
      },
      correlationId: event.requestId,
    });
  };
}
