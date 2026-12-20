import { noteSwallowed } from "../../platform/swallowed";
import type { CapabilityAuditWriter } from "../capabilities/audit";
import type { ExternalConnectionAudit, ExternalConnectionAuditEvent } from "./types";

/**
 * Lifecycle audit for external connections (AR-B3).
 *
 * Records creation, revocation and grant replacement with the owning user and connection id. The credential and its
 * hash are never arguments here, so they cannot leak into the evidence chain through this path. The audit write is
 * isolated like the capability sink: a failed audit must not fail a lifecycle response the caller already received.
 */
export function createEvidenceExternalConnectionAudit(
  write: CapabilityAuditWriter,
): ExternalConnectionAudit {
  return async (event) => {
    try {
      await write({
        orgId: event.orgId,
        action: event.action,
        actorType: "user",
        actorId: event.actorId,
        subjectType: "external_connection",
        subjectId: event.connectionId,
        metadata: {
          connectionId: event.connectionId,
          userId: event.actorId,
          label: event.label,
          ...(event.grants ? { grants: [...event.grants] } : {}),
          ...(event.expiresAt !== undefined
            ? { expiresAt: event.expiresAt ? event.expiresAt.toISOString() : null }
            : {}),
        },
        ...(event.requestId ? { correlationId: event.requestId } : {}),
      });
    } catch (cause) {
      noteSwallowed("external-connections.audit", cause);
    }
  };
}

/** Test-friendly collector, mirroring the capability audit seam. */
export type ExternalConnectionAuditSink = (event: ExternalConnectionAuditEvent) => void;

export function createCollectingExternalConnectionAudit(
  events: ExternalConnectionAuditEvent[],
): ExternalConnectionAudit {
  return (event) => {
    events.push(event);
  };
}
