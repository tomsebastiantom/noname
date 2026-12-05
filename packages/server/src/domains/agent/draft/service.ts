import { hasPermission, type PermissionKey, type WriteAudit } from "@noname/auth";
import { type AgentDraftKind, type AgentDraftStatus, agentCatalogueEntry } from "@noname/contracts";
import { isStoreAdmin } from "../../../kernel/auth/http/guards";
import type { AuthorizationPort } from "../../../kernel/auth/ports";
import type { DocumentStorage } from "../../../kernel/documents/ports";
import {
  ConflictError,
  DomainError,
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
} from "../../../kernel/errors/domain-error";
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
}

export interface AgentDraftService {
  /** Record a proposal. Used by the worker for every draft an agent produces. */
  create(
    orgId: string,
    input: CreateAgentDraftInput,
    audit?: AgentDraftAudit,
  ): Promise<AgentDraftDTO>;
  get(orgId: string, id: string): Promise<AgentDraftDTO | null>;
  list(orgId: string, filters?: AgentDraftFilters): Promise<AgentDraftDTO[]>;
  /** The review read: the draft plus its diff against live state. */
  review(orgId: string, id: string): Promise<AgentDraftDTO & { diff: AgentDraftDiff }>;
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
  apply(
    orgId: string,
    id: string,
    actor: AgentDraftActor,
    audit: WriteAudit,
    options?: { force?: boolean },
  ): Promise<AgentDraftDTO>;
  /** The permission the human route for a kind requires; null when the kind has no wired applier. */
  permissionFor(kind: AgentDraftKind): PermissionKey | null;
}

const REVIEWABLE: readonly AgentDraftStatus[] = ["draft", "approved"];

function kindLabel(kind: AgentDraftKind): string {
  return kind === "template" ? "notification template" : kind;
}

/**
 * The draft lifecycle: propose → review → approve/apply or reject (F1).
 *
 * Two rules hold the safety story together:
 * 1. An apply is checked against the **live value the draft was based on**. A target edited after the proposal is
 *    drift, and apply refuses it unless the operator forces — the same "review reads what will change" promise the
 *    documents gate makes with `If-Match`.
 * 2. An apply writes through the applier, which calls the human domain service with the human's `WriteAudit`; the
 *    platform permission and the document-level Keto check happen before that call, not inside the agent runtime.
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

  function assertReviewable(draft: AgentDraftDTO): void {
    if (!REVIEWABLE.includes(draft.status)) {
      throw new ConflictError(`Draft ${draft.id} is ${draft.status}, not reviewable`, {
        status: draft.status,
      });
    }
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

  /**
   * The document-level half of the human edit check (Keto on the folder, else the document).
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
    const subject = { type: "User" as const, id: actor.userId };
    if (collectionSlug) {
      const allowed = await deps.authorization.check({
        subject,
        permission: "edit",
        namespace: "Collection",
        objectId: collectionSlug,
      });
      if (allowed) return;
    }
    const onDocument = await deps.authorization.check({
      subject,
      permission: "edit",
      namespace: "Document",
      objectId: doc.id,
    });
    if (!onDocument) {
      throw new DomainError("You cannot edit this document", "FORBIDDEN", 403, {
        documentId,
      });
    }
  }

  async function evidence(
    orgId: string,
    action: string,
    draft: AgentDraftDTO,
    audit: WriteAudit,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    if (!deps.evidence) return;
    await deps.evidence({
      orgId,
      action,
      subjectType: "agent_draft",
      subjectId: draft.id,
      actorId: audit.actorId,
      idempotencyKey: `${action}:${draft.id}`,
      metadata: {
        kind: draft.kind,
        taskId: draft.taskId,
        registeredAgentId: draft.registeredAgentId,
        ...metadata,
      },
    });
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

    list: (orgId, filters) => deps.storage.listDrafts(orgId, filters),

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
          proposed: applier ? applier.proposedValue(draft) : draft.payload,
          baseHash: draft.baseHash,
        }),
      };
    },

    async approve(orgId, id, _actor, audit) {
      const draft = await deps.storage.findDraftById(orgId, id);
      if (!draft) throw new NotFoundError("Agent draft", id);
      assertReviewable(draft);
      // Approval is a review decision, not a write: it needs the reviewer gate (in the route), not the write key.
      applierFor(draft.kind);
      const approvedBy = {
        actorType: audit.actorType,
        actorId: audit.actorId,
        onBehalfOf: audit.onBehalfOf ?? null,
        at: now(),
      };
      const saved = await deps.storage.updateDraft(orgId, id, {
        status: "approved",
        approvedBy,
      });
      await evidence(orgId, "agent.draft.approved", saved, audit, { kind: saved.kind });
      return saved;
    },

    async reject(orgId, id, _actor, audit, reason) {
      const draft = await deps.storage.findDraftById(orgId, id);
      if (!draft) throw new NotFoundError("Agent draft", id);
      assertReviewable(draft);
      // Rejecting makes nothing live, so it needs no write permission — the same rule the task reject route uses.
      const rejectedBy = {
        actorType: audit.actorType,
        actorId: audit.actorId,
        onBehalfOf: audit.onBehalfOf ?? null,
        at: now(),
      };
      const saved = await deps.storage.updateDraft(orgId, id, {
        status: "rejected",
        rejectedBy,
      });
      await evidence(orgId, "agent.draft.rejected", saved, audit, {
        kind: saved.kind,
        reason: reason ?? null,
      });
      return saved;
    },

    async apply(orgId, id, actor, audit, options = {}) {
      const draft = await deps.storage.findDraftById(orgId, id);
      if (!draft) throw new NotFoundError("Agent draft", id);
      if (!REVIEWABLE.includes(draft.status)) {
        throw new ConflictError(`Draft ${draft.id} is ${draft.status}, not applyable`, {
          status: draft.status,
        });
      }
      const applier = applierFor(draft.kind);
      assertPermission(actor, applier);

      const base = await applier.snapshot(orgId, draft);
      const diff = buildAgentDraftDiff({
        base,
        proposed: applier.proposedValue(draft),
        baseHash: draft.baseHash,
      });
      if (diff.drifted && !options.force) {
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

      // The claim is the concurrency guard: one apply per draft, even under a double click or a retried request.
      const claimed = await deps.storage.claimDraftApply(orgId, id);
      if (!claimed) {
        if (!options.force) {
          throw new ConflictError("An apply for this draft is already in progress", {
            code: "AGENT_DRAFT_APPLY_IN_PROGRESS",
          });
        }
        await deps.storage.releaseDraftApply(orgId, id);
        const reclaimed = await deps.storage.claimDraftApply(orgId, id);
        if (!reclaimed) {
          throw new ConflictError("The draft could not be re-claimed for a forced apply", {
            code: "AGENT_DRAFT_APPLY_IN_PROGRESS",
          });
        }
      }

      try {
        const { appliedRef } = await applier.apply({ orgId, draft, audit });
        const appliedBy = {
          actorType: audit.actorType,
          actorId: audit.actorId,
          onBehalfOf: audit.onBehalfOf ?? null,
          at: now(),
        };
        const saved = await deps.storage.updateDraft(orgId, id, {
          status: "applied",
          appliedRef,
          appliedBy,
        });
        await evidence(orgId, "agent.draft.applied", saved, audit, {
          kind: saved.kind,
          appliedRef,
          forced: Boolean(options.force && diff.drifted),
          baseHash: diff.baseHash,
          currentHash: diff.currentHash,
        });
        return saved;
      } catch (err) {
        // A failed write must not leave the draft looking applied; the claim goes back so review can retry.
        await deps.storage.releaseDraftApply(orgId, id).catch(() => undefined);
        throw err;
      }
    },
  };
}
