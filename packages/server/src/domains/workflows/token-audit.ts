import { noteSwallowed } from "../../platform/swallowed";

/**
 * The audit seam for the token management surface (A3).
 *
 * Minting a credential is an identity-adjacent act: it creates something that can start runs and deliver facts
 * **without a person present**. The repo's rule for privileged mutations is that they go into the evidence chain
 * (`capabilities/audit.ts` is the same shape, and `auth`'s `WriteAudit` records actor attribution on document
 * writes) — so mint and revoke report here, with the actor, the token id, the workflow, the scopes and the expiry.
 *
 * A sink is injected by composition (the evidence service, like the capability sink). Absent, nothing is recorded at
 * this layer: the routes do not invent an audit store, and `createWorkflowsRoutes` logs a production warning so an
 * unconfigured deployment is visible rather than silently unaudited.
 */

export type WorkflowTokenAuditAction = "workflow.token.minted" | "workflow.token.revoked";

export type WorkflowTokenAuditEvent = {
  orgId: string;
  action: WorkflowTokenAuditAction;
  /** The human who minted or revoked it (the only actor this surface accepts). */
  actorId: string;
  tokenId: string;
  workflowId: string;
  scopes: string[];
  /** Mint only: the instant the credential stops working. */
  expiresAt?: string;
  /** The request, so the audit row joins the trace that made it. */
  requestId?: string;
};

export type WorkflowTokenAudit = (event: WorkflowTokenAuditEvent) => Promise<void> | void;

/**
 * Record one action, isolating the sink's failure from the action it describes.
 *
 * A mint that succeeded must not be reported as failed because its audit row could not be written — the credential
 * is already in the caller's hands at that point. The failure is counted (`noteSwallowed`) rather than dropped.
 */
export async function recordWorkflowTokenAudit(
  audit: WorkflowTokenAudit | undefined,
  event: WorkflowTokenAuditEvent,
): Promise<void> {
  if (!audit) return;
  try {
    await audit(event);
  } catch (cause) {
    noteSwallowed("workflows.token.audit", cause);
  }
}

/**
 * The subset of `EvidenceService.audit` this seam needs — structural, so the workflow domain never imports evidence.
 *
 * One action (`workflow.token.minted` / `.revoked`) with the details in metadata: `listAudit({ actionPrefix:
 * "workflow.token." })` finds the whole history of a credential, and a new field does not need a new action name.
 */
export type WorkflowTokenAuditWriter = (input: {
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

export function createEvidenceWorkflowTokenAudit(
  write: WorkflowTokenAuditWriter,
): WorkflowTokenAudit {
  return async (event) => {
    await write({
      orgId: event.orgId,
      action: event.action,
      actorType: "user",
      actorId: event.actorId,
      subjectType: "workflow_token",
      subjectId: event.tokenId,
      metadata: {
        workflowId: event.workflowId,
        scopes: event.scopes,
        ...(event.expiresAt ? { expiresAt: event.expiresAt } : {}),
      },
      ...(event.requestId ? { correlationId: event.requestId } : {}),
    });
  };
}
