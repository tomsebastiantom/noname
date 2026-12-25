import { hasPermission, type PermissionKey, type WriteAudit } from "@noname/auth";
import { type AgentDraftKind, agentCatalogueEntry, type CursorPage } from "@noname/contracts";
import { hasDocumentEditGrant } from "../../../kernel/auth/document-edit";
import type { AuthorizationPort } from "../../../kernel/auth/ports";
import type { DocumentStorage } from "../../../kernel/documents/ports";
import {
  ConflictError,
  DomainError,
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
} from "../../../kernel/errors/domain-error";
import { type CursorCodec, pageFromRows } from "../../../kernel/http/pagination";
import { noteSwallowed } from "../../../platform/swallowed";
import { isStoreAdmin } from "../../auth/http/middleware";
import {
  AGENT_DRAFTS_CURSOR_KIND,
  type AgentListPageQuery,
  agentCursorCodec,
  agentDraftsFingerprint,
  assertAgentListCursorPosition,
} from "../pagination";
import type { AgentDraftApplier } from "./appliers";
import { type AgentDraftDiff, buildAgentDraftDiff, hashAgentDraftValue } from "./diff";
import type {
  AgentDraftAudit,
  AgentDraftDTO,
  AgentDraftFilters,
  AgentDraftStorage,
  CreateAgentDraftInput,
} from "./ports";

/** The evidence row an apply/reject/approve writes; narrower than the evidence service so tests need no database. */
export type AgentDraftEvidenceAudit = (input: {
  orgId: string;
  action: string;
  /** The writer's own vocabulary, so the audit can say "an agent proposed this" rather than "a user". */
  actorType: "human" | "agent" | "service";
  subjectType: string;
  subjectId: string;
  actorId?: string;
  reason?: string;
  idempotencyKey?: string;
  metadata?: Record<string, unknown>;
}) => Promise<unknown>;

/** The person applying a draft: the same identity the human HTTP route would carry. */
export interface AgentDraftActor {
  userId: string;
  permissions: PermissionKey[];
}

export interface AgentDraftServiceDeps {
  storage: AgentDraftStorage;
  appliers: Partial<Record<AgentDraftKind, AgentDraftApplier>>;
  /** Keto, for the document-level half of the human edit check. */
  authorization?: AuthorizationPort;
  /** Folder/document lookup the Keto check needs; the agent domain is not otherwise given document storage. */
  documentAccess?: Pick<DocumentStorage, "findDocumentById" | "findCollectionSlug">;
  evidence?: AgentDraftEvidenceAudit;
  now?: () => Date;
  /** Shared opaque cursor codec; absent, the lazy env-configured codec is resolved when a cursor is emitted. */
  cursorCodec?: CursorCodec;
}

export interface AgentDraftService {
  /** Record a proposal. Used by the worker for every draft an agent produces. */
  create(
    orgId: string,
    input: CreateAgentDraftInput,
    audit?: AgentDraftAudit,
  ): Promise<AgentDraftDTO>;
  get(orgId: string, id: string): Promise<AgentDraftDTO | null>;
  list(
    orgId: string,
    filters: AgentDraftFilters,
    pageRequest: AgentListPageQuery,
  ): Promise<CursorPage<AgentDraftDTO>>;
  /** All drafts of one run, paging the store to exhaustion; page review/publish must not stop at the first page. */
  listAllForTask(orgId: string, taskId: string): Promise<AgentDraftDTO[]>;
  /** The review read: the draft plus its diff against live state. */
  review(orgId: string, id: string): Promise<AgentDraftDTO & { diff: AgentDraftDiff }>;
  /**
   * Whether the draft still validates through its kind's real applier: the live snapshot can be
   * read and the proposed value projects without a validation error. This is the review surface's
   * `validated` flag; it is not inferred from the viewer's permission or the diff read.
   */
  validate(orgId: string, id: string): Promise<boolean>;
  approve(
    orgId: string,
    id: string,
    actor: AgentDraftActor,
    audit: WriteAudit,
  ): Promise<AgentDraftDTO>;
  reject(
    orgId: string,
    id: string,
    actor: AgentDraftActor,
    audit: WriteAudit,
    reason?: string,
  ): Promise<AgentDraftDTO>;
  /** Reject every open draft of a run — rejecting the run means rejecting what it proposed. */
  rejectForTask(
    orgId: string,
    taskId: string,
    actor: AgentDraftActor,
    audit: WriteAudit,
    reason?: string,
  ): Promise<number>;
  apply(
    orgId: string,
    id: string,
    actor: AgentDraftActor,
    audit: WriteAudit,
    options?: { force?: boolean; forceReason?: string },
  ): Promise<AgentDraftDTO>;
  /** The permission the human route for a kind requires; null when the kind has no wired applier. */
  permissionFor(kind: AgentDraftKind): PermissionKey | null;
}

/** A claim older than this may be replaced by a forced apply (a crashed process, not a live one). */
export const APPLY_CLAIM_STALE_MS = 5 * 60_000;

function kindLabel(kind: AgentDraftKind): string {
  return kind === "template" ? "notification template" : kind;
}

/**
 * The draft lifecycle: propose → review → approve → apply, or reject (F1).
 *
 * Transitions are compare-and-swap, not read-then-write: `approve` only moves `draft → approved`, `reject` only
 * moves an **unclaimed** `draft|approved → rejected`, and `apply` only claims an `approved` draft. A concurrent
 * decision therefore loses with a 409 instead of overwriting the winner (an approve landing after an apply used to
 * restore a reviewable status on an applied draft).
 *
 * The apply claim is a conditional update with an owner id and timestamp: a second apply cannot take a live claim,
 * and `force` may only replace one older than {@link APPLY_CLAIM_STALE_MS}. Two live writes for one draft require
 * two live claims, which this rule makes impossible.
 */
export function createAgentDraftService(deps: AgentDraftServiceDeps): AgentDraftService {
  const now = deps.now ?? (() => new Date());

  function applierFor(kind: AgentDraftKind): AgentDraftApplier {
    const applier = deps.appliers[kind];
    if (!applier) {
      throw new ServiceUnavailableError(
        `Applying a ${kindLabel(kind)} draft is not wired on this deployment`,
        { kind },
      );
    }
    return applier;
  }

  function assertPermission(actor: AgentDraftActor, applier: AgentDraftApplier): void {
    if (!hasPermission(actor.permissions, applier.permission)) {
      throw new DomainError(
        `Applying a ${applier.kind} draft requires ${applier.permission}`,
        "FORBIDDEN",
        403,
        { permission: applier.permission },
      );
    }
  }

  function lostTransition(draft: AgentDraftDTO, wanted: string): ConflictError {
    return new ConflictError(
      `Draft ${draft.id} is ${draft.status}; another decision won the ${wanted} transition`,
      { code: "AGENT_DRAFT_STATE_CONFLICT", status: draft.status, wanted },
    );
  }

  /**
   * The document-level half of the human edit check: the same Keto rule, from one function.
   *
   * Without the document lookup this refuses rather than writes: an agent apply that skipped a check the human
   * route performs would be exactly the privileged shortcut this feature exists to prevent.
   */
  async function assertDocumentEdit(
    orgId: string,
    documentId: string,
    actor: AgentDraftActor,
  ): Promise<void> {
    if (isStoreAdmin(actor.permissions)) return;
    if (!deps.documentAccess || !deps.authorization) {
      throw new ServiceUnavailableError(
        "Applying a draft that edits a document requires the document-access check to be wired",
        { documentId },
      );
    }
    const doc = await deps.documentAccess.findDocumentById(orgId, documentId);
    if (!doc || doc.orgId !== orgId) {
      throw new NotFoundError("Document", documentId);
    }
    const collectionSlug = doc.collectionId
      ? await deps.documentAccess.findCollectionSlug(orgId, doc.collectionId)
      : null;
    const allowed = await hasDocumentEditGrant(
      deps.authorization,
      { type: "User", id: actor.userId },
      {
        id: doc.id,
        collectionSlug,
      },
      orgId,
    );
    if (!allowed) {
      throw new DomainError("You cannot edit this document", "FORBIDDEN", 403, { documentId });
    }
  }

  async function evidence(
    orgId: string,
    action: string,
    draft: AgentDraftDTO,
    audit: WriteAudit,
    metadata: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<void> {
    if (!deps.evidence) return;
    try {
      await deps.evidence({
        orgId,
        action,
        actorType: audit.actorType,
        subjectType: "agent_draft",
        subjectId: draft.id,
        actorId: audit.actorId,
        idempotencyKey: idempotencyKey ?? `${action}:${draft.id}`,
        metadata: {
          kind: draft.kind,
          taskId: draft.taskId,
          registeredAgentId: draft.registeredAgentId,
          ...metadata,
        },
      });
    } catch (cause) {
      // The row is the system of record (status + applied_by/rejected_by); the audit row is its projection. A
      // failed projection must not turn a completed transition into a 500 that a retry then answers with 409.
      noteSwallowed("agent.draft#evidence-projection", cause);
    }
  }

  return {
    permissionFor(kind) {
      return deps.appliers[kind]?.permission ?? null;
    },

    async create(orgId, input, audit) {
      if (!input.summary.trim()) throw new ValidationError("summary", "a draft needs a summary");
      if (input.agentType) {
        const entry = agentCatalogueEntry(input.agentType);
        if (!entry) {
          throw new ValidationError("agentType", `unknown agent type: ${input.agentType}`);
        }
        // The analyst may propose nothing: an empty allowlist is a statement, not a missing value.
        if (!entry.draftKinds.includes(input.kind)) {
          throw new ValidationError(
            "kind",
            `${input.agentType} may not propose a ${input.kind} draft`,
          );
        }
      }

      const draftId = crypto.randomUUID();
      const timestamp = now();
      // The base is read through the applier at proposal time, so drift is detected against what the agent saw.
      const applier = deps.appliers[input.kind];
      let base: Record<string, unknown> | null = null;
      if (applier && input.baseHash === undefined) {
        const probe: AgentDraftDTO = {
          id: draftId,
          orgId,
          taskId: input.taskId ?? null,
          registeredAgentId: input.registeredAgentId ?? null,
          agentType: input.agentType ?? null,
          kind: input.kind,
          status: "draft",
          summary: input.summary,
          payload: input.payload,
          baseHash: null,
          appliedRef: null,
          applyClaimedAt: null,
          createdBy: null,
          approvedBy: null,
          appliedBy: null,
          rejectedBy: null,
          createdAt: timestamp,
          updatedAt: timestamp,
        };
        base = await applier.snapshot(orgId, probe);
      }

      const createdBy = audit
        ? {
            actorType: audit.actorType,
            actorId: audit.actorId,
            onBehalfOf: audit.onBehalfOf ?? null,
            at: timestamp,
          }
        : null;
      const saved = await deps.storage.createDraft(orgId, {
        id: draftId,
        orgId,
        taskId: input.taskId ?? null,
        registeredAgentId: input.registeredAgentId ?? null,
        agentType: input.agentType ?? null,
        kind: input.kind,
        status: "draft",
        summary: input.summary,
        payload: input.payload,
        baseHash:
          input.baseHash !== undefined ? input.baseHash : base ? hashAgentDraftValue(base) : null,
        appliedRef: null,
        applyClaimedAt: null,
        createdBy,
        approvedBy: null,
        appliedBy: null,
        rejectedBy: null,
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      if (audit) {
        await evidence(orgId, "agent.draft.proposed", saved, audit, {
          kind: saved.kind,
          summary: saved.summary,
        });
      }
      return saved;
    },

    async list(orgId, filters, pageRequest) {
      const position =
        pageRequest.position === null ? null : assertAgentListCursorPosition(pageRequest.position);
      const rows = await deps.storage.listDrafts(orgId, filters, {
        limit: pageRequest.limit,
        position,
      });
      // The store returns at most `limit + 1`; only resolve cursor keys when a continuation exists.
      const page =
        rows.length <= pageRequest.limit
          ? { items: rows, nextCursor: null }
          : pageFromRows(rows, pageRequest.limit, (row) => [row.cursorCreatedAt, row.id] as const, {
              codec: deps.cursorCodec ?? agentCursorCodec(),
              kind: AGENT_DRAFTS_CURSOR_KIND,
              fingerprint: agentDraftsFingerprint({
                ...(filters.status ? { status: filters.status } : {}),
                ...(filters.kind ? { kind: filters.kind } : {}),
                ...(filters.taskId ? { taskId: filters.taskId } : {}),
                ...(filters.ownerUserId ? { ownerUserId: filters.ownerUserId } : {}),
              }),
            });
      // Drop the internal exact sort key before any DTO leaves the domain.
      return {
        items: page.items.map(({ cursorCreatedAt: _cursor, ...draft }) => draft),
        nextCursor: page.nextCursor,
      };
    },

    async listAllForTask(orgId, taskId) {
      const limit = 100;
      const all: AgentDraftDTO[] = [];
      let position: AgentListPageQuery["position"] = null;
      while (true) {
        const rows = await deps.storage.listDrafts(orgId, { taskId }, { limit, position });
        const pageRows = rows.length > limit ? rows.slice(0, limit) : rows;
        all.push(...pageRows.map(({ cursorCreatedAt: _cursor, ...draft }) => draft));
        if (rows.length <= limit) return all;
        const last = pageRows[pageRows.length - 1];
        if (!last) return all;
        position = [last.cursorCreatedAt, last.id];
      }
    },

    get: (orgId, id) => deps.storage.findDraftById(orgId, id),

    async review(orgId, id) {
      const draft = await deps.storage.findDraftById(orgId, id);
      if (!draft) throw new NotFoundError("Agent draft", id);
      const applier = deps.appliers[draft.kind];
      // A kind with no applier still reviews: the diff is against "no base", which is honest about what apply knows.
      const base = applier ? await applier.snapshot(orgId, draft) : null;
      return {
        ...draft,
        diff: buildAgentDraftDiff({
          base,
          proposed: applier ? applier.proposedValue(draft, base) : draft.payload,
          baseHash: draft.baseHash,
        }),
      };
    },

    async validate(orgId, id) {
      const draft = await deps.storage.findDraftById(orgId, id);
      if (!draft) throw new NotFoundError("Agent draft", id);
      const applier = deps.appliers[draft.kind];
      if (!applier) return false;
      try {
        const base = await applier.snapshot(orgId, draft);
        applier.proposedValue(draft, base);
        return true;
      } catch (cause) {
        noteSwallowed("agent.draft#validate", cause);
        return false;
      }
    },

    async approve(orgId, id, _actor, audit) {
      const draft = await deps.storage.findDraftById(orgId, id);
      if (!draft) throw new NotFoundError("Agent draft", id);
      applierFor(draft.kind);
      // Approval is a review decision, not a write: it needs the reviewer gate (in the route), not the write key.
      const approvedBy = {
        actorType: audit.actorType,
        actorId: audit.actorId,
        onBehalfOf: audit.onBehalfOf ?? null,
        at: now(),
      };
      const saved = await deps.storage.updateDraft(
        orgId,
        id,
        { status: "approved", approvedBy },
        { statuses: ["draft"] },
      );
      if (!saved) throw lostTransition(draft, "approve");
      await evidence(orgId, "agent.draft.approved", saved, audit, { kind: saved.kind });
      return saved;
    },

    async reject(orgId, id, _actor, audit, reason) {
      const draft = await deps.storage.findDraftById(orgId, id);
      if (!draft) throw new NotFoundError("Agent draft", id);
      // Rejecting makes nothing live, so it needs no write permission — the same rule the task reject route uses.
      const rejectedBy = {
        actorType: audit.actorType,
        actorId: audit.actorId,
        onBehalfOf: audit.onBehalfOf ?? null,
        at: now(),
      };
      // Only while unclaimed: an apply that has the claim owns the row.
      const saved = await deps.storage.updateDraft(
        orgId,
        id,
        { status: "rejected", rejectedBy },
        { statuses: ["draft", "approved"], unclaimed: true },
      );
      if (!saved) throw lostTransition(draft, "reject");
      await evidence(orgId, "agent.draft.rejected", saved, audit, {
        kind: saved.kind,
        reason: reason ?? null,
      });
      return saved;
    },

    async rejectForTask(orgId, taskId, _actor, audit, reason) {
      const rejectedBy = {
        actorType: audit.actorType,
        actorId: audit.actorId,
        onBehalfOf: audit.onBehalfOf ?? null,
        at: now(),
      };
      const count = await deps.storage.rejectOpenDraftsForTask(orgId, taskId, rejectedBy);
      if (count > 0 && deps.evidence) {
        try {
          await deps.evidence({
            orgId,
            action: "agent.drafts.rejected_with_run",
            actorType: audit.actorType,
            subjectType: "agent_task",
            subjectId: taskId,
            actorId: audit.actorId,
            idempotencyKey: `agent.drafts.rejected_with_run:${taskId}`,
            metadata: { taskId, count, reason: reason ?? null },
          });
        } catch (cause) {
          noteSwallowed("agent.draft#reject-with-run-evidence", cause);
        }
      }
      return count;
    },

    async apply(orgId, id, actor, audit, options = {}) {
      const draft = await deps.storage.findDraftById(orgId, id);
      if (!draft) throw new NotFoundError("Agent draft", id);
      if (draft.status !== "approved") {
        // Apply is the second step: review → approve → apply. A draft status here is not "ready to write".
        throw new ConflictError(
          draft.status === "draft"
            ? "Approve the draft before applying it"
            : `Draft ${draft.id} is ${draft.status}, not applyable`,
          { code: "AGENT_DRAFT_NOT_APPROVED", status: draft.status },
        );
      }
      const applier = applierFor(draft.kind);
      assertPermission(actor, applier);

      const force = options.force === true;
      const forceReason = options.forceReason?.trim();
      if (force && !forceReason) {
        // A forced write is the one path that can replace a target/holder; it must say why.
        throw new ValidationError("forceReason", "a forced apply needs a reason");
      }

      const base = await applier.snapshot(orgId, draft);
      const diff = buildAgentDraftDiff({
        base,
        proposed: applier.proposedValue(draft, base),
        baseHash: draft.baseHash,
      });
      if (diff.drifted && !force) {
        throw new ConflictError(
          "The live value changed since this draft was proposed; re-review it or apply with force",
          {
            code: "AGENT_DRAFT_DRIFTED",
            baseHash: diff.baseHash,
            currentHash: diff.currentHash,
          },
        );
      }

      const targetDocumentId = applier.targetDocumentId(draft);
      if (targetDocumentId) await assertDocumentEdit(orgId, targetDocumentId, actor);

      // The claim is a conditional update: without force only an unclaimed row matches; with force only an
      // abandoned one (older than the stale window). A live claim is never stolen, so two applies cannot both write.
      const claimId = crypto.randomUUID();
      const staleBefore = force ? new Date(now().getTime() - APPLY_CLAIM_STALE_MS) : null;
      const claimed = await deps.storage.claimDraftApply(orgId, id, claimId, staleBefore);
      if (!claimed) {
        throw new ConflictError(
          "An apply for this draft is already in progress; retry with force only if that apply is abandoned",
          { code: "AGENT_DRAFT_APPLY_IN_PROGRESS" },
        );
      }

      try {
        const { appliedRef } = await applier.apply({ orgId, draft, audit });
        const appliedBy = {
          actorType: audit.actorType,
          actorId: audit.actorId,
          onBehalfOf: audit.onBehalfOf ?? null,
          at: now(),
        };
        const saved = await deps.storage.completeDraftApply(orgId, id, claimId, {
          appliedRef,
          appliedBy,
        });
        if (!saved) {
          throw new ConflictError("The apply claim was lost before the draft was marked applied", {
            code: "AGENT_DRAFT_APPLY_CLAIM_LOST",
          });
        }
        // The attempt id is in the key: a forced re-apply is a second audited attempt, not a duplicate replay.
        await evidence(
          orgId,
          "agent.draft.applied",
          saved,
          audit,
          {
            kind: saved.kind,
            appliedRef,
            forced: force,
            forceReason: forceReason ?? null,
            baseHash: diff.baseHash,
            currentHash: diff.currentHash,
          },
          `agent.draft.applied:${saved.id}:${claimId}`,
        );
        return saved;
      } catch (err) {
        // Only this caller's claim goes back; a forced reclaim by another attempt is untouched. A failed release
        // is recorded, never silently discarded (SRV-C-05 / error-taxonomy).
        await deps.storage
          .releaseDraftApply(orgId, id, claimId)
          .catch((cause) => noteSwallowed("agent.draft#release-claim", cause));
        throw err;
      }
    },
  };
}
