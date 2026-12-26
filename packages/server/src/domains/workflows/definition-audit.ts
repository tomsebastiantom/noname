import { noteSwallowed } from "../../platform/swallowed";
import type { WorkflowActorKind } from "./lifecycle";
import type { WorkflowDocumentSource } from "./ports";

/**
 * The audit seam for the definition **lifecycle** (RFC-WORKFLOW-005 §D6).
 *
 * Draft creation/save and the publish/retire transitions are the lifecycle acts recorded here. Draft authoring may be
 * a human or an agent (`workflows:draft`); publishing and retiring are deliberately human acts that change what every
 * new run may execute. The repo's rule for privileged mutations is that they go into the evidence chain
 * (`token-audit.ts` is the same shape, `capabilities/audit.ts` before it), so all of them report here with the actor,
 * the version and the request. The recording happens in the workflow **service**, after the successful write, so every
 * authoring channel (HTTP routes, generated compile/apply, an in-process caller) is audited exactly once; the HTTP
 * route never emits a lifecycle row.
 *
 * Why a **separate seam** from the token audit rather than a wider token event: a token event is about a credential
 * (`subjectId` is a token id, `scopes` is required); a lifecycle event is about a version. Merging them would make every
 * token field optional and every definition field optional — a union nothing can validate. Two narrow seams, one
 * injected sink each, is the shape the two subjects actually have.
 *
 * A sink is injected by composition (the evidence service). Absent, nothing is recorded at this layer: the service does
 * not invent an audit store, and `createWorkflowService` logs a production warning so an unconfigured deployment is
 * visible rather than silently unaudited — exactly the token surface's rule.
 */

export type WorkflowDocumentAuditAction =
  | "workflow.definition.drafted"
  | "workflow.definition.draft_saved"
  | "workflow.definition.published"
  | "workflow.definition.retired";

export type WorkflowDocumentAuditEvent = {
  orgId: string;
  action: WorkflowDocumentAuditAction;
  /**
   * The actor the service's gate admitted. A draft can be authored by a human or an agent (RFC-005 §D7); publish and
   * retire are human-only, so their rows always carry `human`.
   */
  actorId: string;
  actorKind: WorkflowActorKind;
  /**
   * The person an agent acted for, from the verified `onBehalfOf` claim. Present only for agent actors; publish/retire
   * never carry it because those transitions refuse agents.
   */
  onBehalfOf?: string;
  /** The version's stable id: the subject of the event. */
  definitionId: string;
  /** The workflow item id: the identity every reference uses. */
  workflowId?: string;
  /** The frozen display name of the version (label only). */
  workflow: string;
  version: number;
  /**
   * Compiled provenance, when this act belongs to a generated workflow. Present so the evidence chain can tell a
   * state-machine-generated version from a hand-authored one without a second action family.
   */
  source?: WorkflowDocumentSource;
  /** The request, so the audit row joins the trace that made it. */
  requestId?: string;
  /**
   * A retirement's state-machine-instance blast radius (RFC-005 §D3b amendment, round 2 P1-3): the state machine versions this document
   * serves and how many live instances are pinned to each. Recorded here because the evidence chain is where the operator
   * reads a blast radius, and because the HTTP retire projection is a wire contract this lane does not change.
   *
   * `null` = not measured (the runtime port is not wired); absent = not a retirement / nothing to report.
   */
  stateMachineInstances?:
    | readonly {
        stateMachine: string;
        typeVersion: number;
        documentName: string;
        workflowVersion: number;
        instances: number;
      }[]
    | null;
};

export type WorkflowDocumentAudit = (event: WorkflowDocumentAuditEvent) => Promise<void> | void;

/**
 * Record one lifecycle act, isolating the sink's failure from the act it describes.
 *
 * A publish that succeeded must not be reported as failed because its audit row could not be written — the version is
 * already live at that point. The failure is counted (`noteSwallowed`) rather than dropped.
 */
export async function recordWorkflowDocumentAudit(
  audit: WorkflowDocumentAudit | undefined,
  event: WorkflowDocumentAuditEvent,
): Promise<void> {
  if (!audit) return;
  try {
    await audit(event);
  } catch (cause) {
    noteSwallowed("workflows.definition.audit", cause);
  }
}

/**
 * The subset of `EvidenceService.audit` this seam needs — structural, so the workflow domain never imports evidence.
 *
 * One action family (`workflow.definition.`) with the details in metadata: `listAudit({ actionPrefix:
 * "workflow.definition." })` is the history of a workflow's governance, and a new field does not need a new action name.
 */
export type WorkflowDocumentAuditWriter = (input: {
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

export function createEvidenceWorkflowDocumentAudit(
  write: WorkflowDocumentAuditWriter,
): WorkflowDocumentAudit {
  return async (event) => {
    await write({
      orgId: event.orgId,
      action: event.action,
      // The evidence service's actor vocabulary has no "agent" arm; a non-human kind is recorded as a service and the
      // exact kind rides in metadata, so the row cannot claim an agent was a person.
      //
      // A **service account** arrives as `actorKind: "human"` (the kernel's human arm, `guards.ts:221-227`) and is
      // therefore recorded as `actorType: "user"` — the kernel does not distinguish it at this layer, and its
      // `actorId` (the service id) is what identifies it. Recorded rather than silently mapped to `service`: inventing
      // a distinction the guard does not make would be a second authorization model hiding in an audit field.
      actorType: event.actorKind === "human" ? "user" : "service",
      actorId: event.actorId,
      subjectType: "workflow_definition",
      subjectId: event.definitionId,
      metadata: {
        workflow: event.workflow,
        version: event.version,
        ...(event.workflowId ? { workflowId: event.workflowId } : {}),
        actorKind: event.actorKind,
        ...(event.onBehalfOf ? { onBehalfOf: event.onBehalfOf } : {}),
        ...(event.source ? { source: event.source } : {}),
        // `null` and absent mean different things (not measured vs not applicable), so the key is written whenever the
        // service answered the question at all.
        ...(event.stateMachineInstances !== undefined
          ? { stateMachineInstances: event.stateMachineInstances ?? "not-measured" }
          : {}),
      },
      ...(event.requestId ? { correlationId: event.requestId } : {}),
    });
  };
}
