import type { WriteAudit } from "@noname/auth";
import type { AgentDraftKind, AgentDraftStatus } from "@noname/contracts";
import type { TaskAuditRecord } from "../ports";

export type { AgentDraftKind, AgentDraftStatus };

/**
 * One agent-authored change, before it is live (F1).
 *
 * The DTO is the server-side shape (`Date`s, not ISO strings); the wire projection lives in
 * `@noname/contracts` and the route validates the serialized form.
 */
export interface AgentDraftDTO {
  id: string;
  orgId: string;
  /** The run that proposed it; null when a producer wrote it without a run. */
  taskId: string | null;
  registeredAgentId: string | null;
  /** A catalogue type when the producer declared one; null for a legacy/unknown agent. */
  agentType: string | null;
  kind: AgentDraftKind;
  status: AgentDraftStatus;
  summary: string;
  payload: Record<string, unknown>;
  /** Hash of the live value at proposal time; null when the draft creates one. */
  baseHash: string | null;
  appliedRef: string | null;
  createdBy: TaskAuditRecord | null;
  approvedBy: TaskAuditRecord | null;
  appliedBy: TaskAuditRecord | null;
  rejectedBy: TaskAuditRecord | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateAgentDraftInput {
  taskId?: string | null;
  registeredAgentId?: string | null;
  agentType?: string | null;
  kind: AgentDraftKind;
  summary: string;
  payload: Record<string, unknown>;
  /** When omitted the service reads the live value through the applier and hashes it. */
  baseHash?: string | null;
}

export interface AgentDraftFilters {
  status?: AgentDraftStatus;
  kind?: AgentDraftKind;
  taskId?: string;
  /**
   * Restricts the list to these registered agents. Set by the route for a caller who is not a store agent admin,
   * so a content writer cannot read another owner's drafts — the same scoping rule the task list applies.
   */
  registeredAgentIds?: string[];
  /** Newest-first cap; the review UI asks for one task's drafts. */
  limit?: number;
}

export interface AgentDraftStorage {
  /** Prefixed so one Postgres adapter can implement the task, draft and kill-switch ports at once. */
  createDraft(orgId: string, input: AgentDraftDTO): Promise<AgentDraftDTO>;
  findDraftById(orgId: string, id: string): Promise<AgentDraftDTO | null>;
  listDrafts(orgId: string, filters?: AgentDraftFilters): Promise<AgentDraftDTO[]>;
  updateDraft(orgId: string, id: string, patch: Partial<AgentDraftDTO>): Promise<AgentDraftDTO>;
  /**
   * Atomically take the apply claim for a reviewable draft.
   *
   * Apply is a read-check-write sequence across a draft and a live domain row, so two clicks (or a retried request)
   * must not both write. The claim is `applied_at` used as a lock: the first caller gets the row, everyone else gets
   * null until `releaseDraftApply` or the completion update. A crash between claim and write leaves the draft
   * claimed; `force` on the service releases and re-claims it, and the audit says so.
   */
  claimDraftApply(orgId: string, id: string): Promise<AgentDraftDTO | null>;
  /** Give the claim back after a failed apply, so the draft can be reviewed and tried again. */
  releaseDraftApply(orgId: string, id: string): Promise<void>;
}

/** What a draft proposes, as the executor reports it — no ids, no audit: the caller supplies those. */
export interface AgentDraftProposal {
  kind: AgentDraftKind;
  summary: string;
  payload: Record<string, unknown>;
}

/** The audit the worker attaches to a proposed draft: the agent, acting for the task's creator. */
export type AgentDraftAudit = WriteAudit;
