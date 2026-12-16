import type { WriteAudit } from "@noname/auth";
import type { AgentDraftKind, AgentDraftStatus } from "@noname/contracts";
import type { AgentListPageRequest } from "../pagination";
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
  /** What apply produced (a layout id, an aggregate name, a content id, `key@vN`). */
  appliedRef: string | null;
  /** When an apply took its claim; null when no apply is in flight. A crashed apply leaves this set and is visible. */
  applyClaimedAt: Date | null;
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
   * Restrict the page to drafts of registered agents this user owns. Applied by the store as a
   * query predicate (subquery), so it scopes rows before the page boundary.
   */
  ownerUserId?: string;
  /**
   * Restricts the list to these registered agents. Set by the route for a caller who is not a store agent admin,
   * so a content writer cannot read another owner's drafts — the same scoping rule the task list applies.
   */
  registeredAgentIds?: string[];
}

/** A draft list row with its exact sort key (`to_char(created_at, ...US)`) for the cursor position. */
export type AgentDraftListRow = AgentDraftDTO & { cursorCreatedAt: string };

export interface AgentDraftStorage {
  /** Prefixed so one Postgres adapter can implement the task, draft and kill-switch ports at once. */
  createDraft(orgId: string, input: AgentDraftDTO): Promise<AgentDraftDTO>;
  findDraftById(orgId: string, id: string): Promise<AgentDraftDTO | null>;
  /** Returns at most `limit + 1` rows in `createdAt DESC, id DESC` order, keyset after `position`. */
  listDrafts(
    orgId: string,
    filters: AgentDraftFilters | undefined,
    page: AgentListPageRequest,
  ): Promise<AgentDraftListRow[]>;
  /**
   * Compare-and-swap a transition. Returns null when the row is no longer in one of `expected.statuses` (or is
   * claimed, when `expected.unclaimed`), which the service maps to a 409. Read-check-write on `id` alone let a
   * concurrent approve land after an apply and restore a reviewable status on an applied draft.
   */
  updateDraft(
    orgId: string,
    id: string,
    patch: Partial<AgentDraftDTO>,
    expected: { statuses: AgentDraftStatus[]; unclaimed?: boolean },
  ): Promise<AgentDraftDTO | null>;
  /**
   * Atomically take the apply claim.
   *
   * The claim is a conditional update on `(status, claim)`, not a release-then-claim: without `staleBefore` only an
   * unclaimed draft can be taken; with it (a `force` after the stale window) an abandoned claim may be replaced.
   * A live claim can never be stolen, so a double apply cannot produce two live writes.
   */
  claimDraftApply(
    orgId: string,
    id: string,
    claimId: string,
    staleBefore: Date | null,
  ): Promise<AgentDraftDTO | null>;
  /** Complete the apply the claim belongs to; null when the claim was lost. */
  completeDraftApply(
    orgId: string,
    id: string,
    claimId: string,
    patch: { appliedRef: string; appliedBy: NonNullable<AgentDraftDTO["appliedBy"]> },
  ): Promise<AgentDraftDTO | null>;
  /** Give back only this caller's claim, after a failed apply. */
  releaseDraftApply(orgId: string, id: string, claimId: string): Promise<void>;
  /**
   * Reject every still-open draft of a run (F1 review round: rejecting a run must reject its drafts).
   *
   * Only unclaimed `draft`/`approved` rows change; applied rows are live state and are never rewritten by this.
   */
  rejectOpenDraftsForTask(
    orgId: string,
    taskId: string,
    rejectedBy: NonNullable<AgentDraftDTO["rejectedBy"]>,
  ): Promise<number>;
}

/** What a draft proposes, as the executor reports it — no ids, no audit: the caller supplies those. */
export interface AgentDraftProposal {
  kind: AgentDraftKind;
  summary: string;
  payload: Record<string, unknown>;
}

/** The audit the worker attaches to a proposed draft: the agent, acting for the task's creator. */
export type AgentDraftAudit = WriteAudit;
