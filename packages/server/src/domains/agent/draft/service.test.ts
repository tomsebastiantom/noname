import { PERMISSIONS, type WriteAudit } from "@noname/auth";
import { describe, expect, it, vi } from "vitest";
import type { AgentDraftApplier } from "./appliers";
import { hashAgentDraftValue } from "./diff";
import type { AgentDraftDTO, AgentDraftStorage } from "./ports";
import { APPLY_CLAIM_STALE_MS, createAgentDraftService } from "./service";

/**
 * The draft lifecycle (F1): propose → review → approve → apply, or reject.
 *
 * Every case fails on `13b0ca44` (no drafts table, no review DTO, no apply). The review round added the ones that
 * matter for concurrency: transitions are compare-and-swap, the apply claim is owner-scoped, and `force` can only
 * replace an abandoned claim.
 */
const HUMAN_AUDIT: WriteAudit = { actorType: "human", actorId: "user-1" };
const ACTOR = {
  userId: "user-1",
  permissions: [PERMISSIONS.LAYOUT_DRAFT_WRITE, PERMISSIONS.RUNTIME_DEFINE],
};

interface MemoryStorage extends AgentDraftStorage {
  rows: Map<string, AgentDraftDTO>;
  claims: Map<string, { claimId: string; at: Date }>;
}

function memoryStorage(): MemoryStorage {
  const rows = new Map<string, AgentDraftDTO>();
  const claims = new Map<string, { claimId: string; at: Date }>();
  const clone = (row: AgentDraftDTO): AgentDraftDTO => ({ ...row, payload: { ...row.payload } });

  return {
    rows,
    claims,
    async createDraft(_orgId, input) {
      rows.set(input.id, clone(input));
      return clone(input);
    },
    async findDraftById(orgId, id) {
      const row = rows.get(id);
      return row && row.orgId === orgId ? clone(row) : null;
    },
    async listDrafts() {
      // The lifecycle tests never list; the pagination tests drive the store contract.
      return [];
    },
    async updateDraft(_orgId, id, patch, expected) {
      const row = rows.get(id);
      if (!row) return null;
      if (!expected.statuses.includes(row.status)) return null;
      if (expected.unclaimed && claims.has(id)) return null;
      const next = { ...row, ...patch, updatedAt: new Date() };
      rows.set(id, next);
      return clone(next);
    },
    async claimDraftApply(_orgId, id, claimId, staleBefore) {
      const row = rows.get(id);
      if (row?.status !== "approved") return null;
      const existing = claims.get(id);
      if (existing) {
        const abandoned = staleBefore !== null && existing.at < staleBefore;
        if (!abandoned) return null;
      }
      claims.set(id, { claimId, at: new Date() });
      return clone(row);
    },
    async completeDraftApply(_orgId, id, claimId, patch) {
      const row = rows.get(id);
      const claim = claims.get(id);
      if (!row || !claim || claim.claimId !== claimId || row.status !== "approved") return null;
      claims.delete(id);
      const next: AgentDraftDTO = {
        ...row,
        status: "applied",
        appliedRef: patch.appliedRef,
        appliedBy: patch.appliedBy,
        applyClaimedAt: null,
        updatedAt: new Date(),
      };
      rows.set(id, next);
      return clone(next);
    },
    async releaseDraftApply(_orgId, id, claimId) {
      if (claims.get(id)?.claimId === claimId) claims.delete(id);
    },
    async rejectOpenDraftsForTask(_orgId, taskId, rejectedBy) {
      let count = 0;
      for (const [id, row] of rows) {
        if (row.taskId !== taskId) continue;
        if (!["draft", "approved"].includes(row.status)) continue;
        if (claims.has(id)) continue;
        rows.set(id, { ...row, status: "rejected", rejectedBy, updatedAt: new Date() });
        count += 1;
      }
      return count;
    },
  };
}

function baseDraft(overrides: Partial<AgentDraftDTO> = {}): AgentDraftDTO {
  return {
    id: "draft-1",
    orgId: "org-1",
    taskId: "task-1",
    registeredAgentId: "agent-1",
    agentType: "site_builder",
    kind: "layout",
    status: "draft",
    summary: "Create a hero",
    payload: { operation: "create", templateName: "hero", spec: { root: "r" } },
    baseHash: null,
    appliedRef: null,
    applyClaimedAt: null,
    createdBy: null,
    approvedBy: null,
    appliedBy: null,
    rejectedBy: null,
    createdAt: new Date("2026-12-05T00:00:00Z"),
    updatedAt: new Date("2026-12-05T00:00:00Z"),
    ...overrides,
  };
}

function applier(overrides: Partial<AgentDraftApplier> = {}): AgentDraftApplier {
  return {
    kind: "layout",
    permission: PERMISSIONS.LAYOUT_DRAFT_WRITE,
    snapshot: vi.fn(async () => null),
    proposedValue: vi.fn((subject: AgentDraftDTO) => {
      const value = subject.payload.spec;
      return value && typeof value === "object"
        ? (value as Record<string, unknown>)
        : subject.payload;
    }),
    targetDocumentId: vi.fn(() => null),
    apply: vi.fn(async () => ({ appliedRef: "layout-1" })),
    ...overrides,
  };
}

async function approvedDraft(
  service: ReturnType<typeof createAgentDraftService>,
  storage: MemoryStorage,
) {
  storage.rows.set("draft-1", baseDraft());
  return service.approve("org-1", "draft-1", ACTOR, HUMAN_AUDIT);
}

describe("proposal", () => {
  it("records the catalogue kind and the hash of the live value it was based on", async () => {
    const storage = memoryStorage();
    const base = { root: "old" };
    const aggregateTypeApplier = applier({
      kind: "aggregate_type",
      permission: PERMISSIONS.RUNTIME_DEFINE,
      snapshot: vi.fn(async () => base),
    });
    const service = createAgentDraftService({
      storage,
      appliers: { aggregate_type: aggregateTypeApplier },
    });

    const created = await service.create(
      "org-1",
      {
        kind: "aggregate_type",
        agentType: "automation",
        summary: "Define receipt-flow",
        payload: { name: "receipt-flow" },
        taskId: "task-1",
      },
      { actorType: "agent", actorId: "agent-1", taskId: "task-1" },
    );

    expect(created.status).toBe("draft");
    expect(created.applyClaimedAt).toBeNull();
    expect(created.baseHash).toBe(hashAgentDraftValue(base));
    expect(storage.rows.get(created.id)?.createdBy).toMatchObject({
      actorType: "agent",
      actorId: "agent-1",
    });
  });

  it("refuses a kind the catalogue agent may not propose", async () => {
    const service = createAgentDraftService({ storage: memoryStorage(), appliers: {} });

    await expect(
      service.create("org-1", {
        kind: "layout",
        agentType: "analyst",
        summary: "s",
        payload: {},
      }),
    ).rejects.toThrow(/may not propose a layout draft/);

    await expect(
      service.create("org-1", {
        kind: "layout",
        agentType: "automation",
        summary: "s",
        payload: {},
      }),
    ).rejects.toThrow(/may not propose a layout draft/);
  });

  it("refuses an unknown catalogue type instead of silently allowing it", async () => {
    const service = createAgentDraftService({ storage: memoryStorage(), appliers: {} });
    await expect(
      service.create("org-1", {
        kind: "layout",
        agentType: "not-an-agent",
        summary: "s",
        payload: {},
      }),
    ).rejects.toThrow(/unknown agent type/);
  });
});

describe("apply", () => {
  it("requires approval first: a draft is not applyable", async () => {
    const storage = memoryStorage();
    const layout = applier();
    const service = createAgentDraftService({ storage, appliers: { layout } });
    storage.rows.set("draft-1", baseDraft());

    await expect(service.apply("org-1", "draft-1", ACTOR, HUMAN_AUDIT)).rejects.toMatchObject({
      code: "CONFLICT",
      details: expect.objectContaining({ code: "AGENT_DRAFT_NOT_APPROVED" }),
    });
    expect(layout.apply).not.toHaveBeenCalled();
  });

  it("writes through the applier with the reviewer's audit and records the applied ref", async () => {
    const storage = memoryStorage();
    const layout = applier();
    const evidence = vi.fn(async () => ({}));
    const service = createAgentDraftService({ storage, appliers: { layout }, evidence });
    await approvedDraft(service, storage);

    const applied = await service.apply("org-1", "draft-1", ACTOR, HUMAN_AUDIT);

    expect(layout.apply).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: "org-1", audit: HUMAN_AUDIT }),
    );
    expect(applied.status).toBe("applied");
    expect(applied.appliedRef).toBe("layout-1");
    expect(applied.appliedBy).toMatchObject({ actorType: "human", actorId: "user-1" });
    expect(evidence).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "agent.draft.applied",
        actorType: "human",
        actorId: "user-1",
        metadata: expect.objectContaining({ appliedRef: "layout-1" }),
      }),
    );
  });

  it("refuses without the human route's permission and writes nothing", async () => {
    const storage = memoryStorage();
    const layout = applier();
    const service = createAgentDraftService({ storage, appliers: { layout } });
    await approvedDraft(service, storage);

    await expect(
      service.apply(
        "org-1",
        "draft-1",
        { userId: "user-2", permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE] },
        HUMAN_AUDIT,
      ),
    ).rejects.toThrow(/requires layout:draft_write/);
    expect(layout.apply).not.toHaveBeenCalled();
    expect(storage.rows.get("draft-1")?.status).toBe("approved");
  });

  it("refuses a drifted draft unless forced, and a forced apply needs a reason", async () => {
    const storage = memoryStorage();
    const base = { root: "old" };
    const layout = applier({
      snapshot: vi.fn(async () => ({ root: "edited-by-someone-else" })),
    });
    const service = createAgentDraftService({ storage, appliers: { layout } });
    storage.rows.set(
      "draft-1",
      baseDraft({
        status: "approved",
        baseHash: hashAgentDraftValue(base),
        payload: { spec: { root: "new" } },
      }),
    );

    await expect(service.apply("org-1", "draft-1", ACTOR, HUMAN_AUDIT)).rejects.toThrow(
      /changed since this draft was proposed/,
    );
    expect(layout.apply).not.toHaveBeenCalled();

    await expect(
      service.apply("org-1", "draft-1", ACTOR, HUMAN_AUDIT, { force: true }),
    ).rejects.toThrow(/needs a reason/);

    const applied = await service.apply("org-1", "draft-1", ACTOR, HUMAN_AUDIT, {
      force: true,
      forceReason: "reviewed the newer live edit",
    });
    expect(applied.status).toBe("applied");
    expect(layout.apply).toHaveBeenCalled();
  });

  it("never steals a live claim: a second apply is refused without a write", async () => {
    const storage = memoryStorage();
    const layout = applier();
    const service = createAgentDraftService({ storage, appliers: { layout } });
    await approvedDraft(service, storage);
    storage.claims.set("draft-1", { claimId: "someone-elses", at: new Date() });

    await expect(service.apply("org-1", "draft-1", ACTOR, HUMAN_AUDIT)).rejects.toThrow(
      /already in progress/,
    );
    await expect(
      service.apply("org-1", "draft-1", ACTOR, HUMAN_AUDIT, {
        force: true,
        forceReason: "stale?",
      }),
    ).rejects.toThrow(/already in progress/);
    expect(layout.apply).not.toHaveBeenCalled();
  });

  it("a forced apply may replace a claim older than the stale window", async () => {
    const storage = memoryStorage();
    const layout = applier();
    const service = createAgentDraftService({ storage, appliers: { layout } });
    await approvedDraft(service, storage);
    storage.claims.set("draft-1", {
      claimId: "crashed-apply",
      at: new Date(Date.now() - APPLY_CLAIM_STALE_MS - 60_000),
    });

    const applied = await service.apply("org-1", "draft-1", ACTOR, HUMAN_AUDIT, {
      force: true,
      forceReason: "the previous apply process died",
    });
    expect(applied.status).toBe("applied");
    expect(layout.apply).toHaveBeenCalledTimes(1);
  });

  it("gives the claim back when the write fails, so review can retry", async () => {
    const storage = memoryStorage();
    const layout = applier({
      apply: vi.fn(async () => {
        throw new Error("domain write failed");
      }),
    });
    const service = createAgentDraftService({ storage, appliers: { layout } });
    await approvedDraft(service, storage);

    await expect(service.apply("org-1", "draft-1", ACTOR, HUMAN_AUDIT)).rejects.toThrow(
      /domain write failed/,
    );
    expect(storage.claims.has("draft-1")).toBe(false);
    expect(storage.rows.get("draft-1")?.status).toBe("approved");
  });

  it("enforces the document-level Keto grant the human edit route enforces", async () => {
    const storage = memoryStorage();
    const layout = applier({ targetDocumentId: vi.fn(() => "layout-1") });
    const denied = createAgentDraftService({
      storage,
      appliers: { layout },
      documentAccess: {
        findDocumentById: vi.fn(async () => ({
          id: "layout-1",
          orgId: "org-1",
          collectionId: null,
        })) as never,
        findCollectionSlug: vi.fn(async () => null),
      },
      authorization: {
        check: vi.fn(async () => false),
        grant: vi.fn(),
        revoke: vi.fn(),
        listDirectUserEditors: vi.fn(async () => []),
        listDirectUserPublishers: vi.fn(async () => []),
        listRelationTuples: vi.fn(async () => []),
      },
    });
    storage.rows.set("draft-1", baseDraft({ status: "approved" }));

    await expect(denied.apply("org-1", "draft-1", ACTOR, HUMAN_AUDIT)).rejects.toThrow(
      /cannot edit this document/,
    );
    expect(layout.apply).not.toHaveBeenCalled();
  });

  it("refuses rather than skipping the document check when it is not wired", async () => {
    const storage = memoryStorage();
    const layout = applier({ targetDocumentId: vi.fn(() => "layout-1") });
    const service = createAgentDraftService({ storage, appliers: { layout } });
    storage.rows.set("draft-1", baseDraft({ status: "approved" }));

    await expect(service.apply("org-1", "draft-1", ACTOR, HUMAN_AUDIT)).rejects.toThrow(
      /document-access check/,
    );
    expect(layout.apply).not.toHaveBeenCalled();
  });

  it("reports an unwired kind as unavailable, not as an empty change", async () => {
    const storage = memoryStorage();
    const service = createAgentDraftService({ storage, appliers: {} });
    storage.rows.set(
      "draft-1",
      baseDraft({ status: "approved", kind: "audience", payload: { audienceKey: "x" } }),
    );

    await expect(service.apply("org-1", "draft-1", ACTOR, HUMAN_AUDIT)).rejects.toThrow(
      /not wired on this deployment/,
    );
  });
});

describe("compare-and-swap transitions", () => {
  it("rejects a second approve instead of re-approving a live draft", async () => {
    const storage = memoryStorage();
    const service = createAgentDraftService({ storage, appliers: { layout: applier() } });
    storage.rows.set("draft-1", baseDraft());

    await service.approve("org-1", "draft-1", ACTOR, HUMAN_AUDIT);
    await expect(service.approve("org-1", "draft-1", ACTOR, HUMAN_AUDIT)).rejects.toMatchObject({
      details: expect.objectContaining({ code: "AGENT_DRAFT_STATE_CONFLICT" }),
    });
  });

  it("cannot approve an applied draft (approve-after-apply was the stale-status bug)", async () => {
    const storage = memoryStorage();
    const service = createAgentDraftService({ storage, appliers: { layout: applier() } });
    await approvedDraft(service, storage);
    await service.apply("org-1", "draft-1", ACTOR, HUMAN_AUDIT);

    await expect(service.approve("org-1", "draft-1", ACTOR, HUMAN_AUDIT)).rejects.toMatchObject({
      details: expect.objectContaining({ code: "AGENT_DRAFT_STATE_CONFLICT" }),
    });
    expect(storage.rows.get("draft-1")?.status).toBe("applied");
  });

  it("reject-vs-approve: only one decision wins", async () => {
    const storage = memoryStorage();
    const service = createAgentDraftService({ storage, appliers: { layout: applier() } });
    storage.rows.set("draft-1", baseDraft());

    await service.approve("org-1", "draft-1", ACTOR, HUMAN_AUDIT);
    await expect(
      service.reject("org-1", "draft-1", ACTOR, HUMAN_AUDIT, "changed my mind"),
    ).resolves.toMatchObject({ status: "rejected" });
    // The approved state never survives a reject as "approved with a rejection record".
    expect(storage.rows.get("draft-1")?.status).toBe("rejected");
  });

  it("rejects a draft that a live apply has claimed", async () => {
    const storage = memoryStorage();
    const service = createAgentDraftService({ storage, appliers: { layout: applier() } });
    await approvedDraft(service, storage);
    storage.claims.set("draft-1", { claimId: "live", at: new Date() });

    await expect(
      service.reject("org-1", "draft-1", ACTOR, HUMAN_AUDIT, "stop"),
    ).rejects.toMatchObject({
      details: expect.objectContaining({ code: "AGENT_DRAFT_STATE_CONFLICT" }),
    });
  });

  it("rejecting the run rejects its open drafts and leaves applied ones alone", async () => {
    const storage = memoryStorage();
    const evidence = vi.fn(async () => ({}));
    const service = createAgentDraftService({
      storage,
      appliers: { layout: applier() },
      evidence,
    });
    storage.rows.set("draft-1", baseDraft({ id: "draft-1" }));
    storage.rows.set("draft-2", baseDraft({ id: "draft-2", status: "approved" }));
    storage.rows.set("draft-3", baseDraft({ id: "draft-3", status: "applied" }));

    const count = await service.rejectForTask(
      "org-1",
      "task-1",
      ACTOR,
      HUMAN_AUDIT,
      "run rejected",
    );

    expect(count).toBe(2);
    expect(storage.rows.get("draft-1")?.status).toBe("rejected");
    expect(storage.rows.get("draft-2")?.status).toBe("rejected");
    expect(storage.rows.get("draft-3")?.status).toBe("applied");
    expect(evidence).toHaveBeenCalledWith(
      expect.objectContaining({ action: "agent.drafts.rejected_with_run" }),
    );
  });
});

describe("review", () => {
  it("returns the diff against live state", async () => {
    const base = { title: "old" };
    const layout = applier({ snapshot: vi.fn(async () => base) });
    const service = createAgentDraftService({ storage: memoryStorage(), appliers: { layout } });
    const created = await service.create("org-1", {
      kind: "layout",
      summary: "hero",
      payload: { operation: "update", documentId: "layout-1", spec: { title: "new" } },
    });

    const reviewed = await service.review("org-1", created.id);
    expect(reviewed.diff.entries).toEqual([
      { path: "$.title", change: "changed", before: "old", after: "new" },
    ]);
    expect(reviewed.diff.drifted).toBe(false);
  });

  it("rejects a draft without writing, and records who", async () => {
    const storage = memoryStorage();
    const layout = applier();
    const evidence = vi.fn(async () => ({}));
    const service = createAgentDraftService({ storage, appliers: { layout }, evidence });
    storage.rows.set("draft-1", baseDraft());

    const rejected = await service.reject("org-1", "draft-1", ACTOR, HUMAN_AUDIT, "wrong tone");

    expect(rejected.status).toBe("rejected");
    expect(rejected.rejectedBy).toMatchObject({ actorType: "human", actorId: "user-1" });
    expect(layout.apply).not.toHaveBeenCalled();
    expect(evidence).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "agent.draft.rejected",
        metadata: expect.objectContaining({ reason: "wrong tone" }),
      }),
    );
  });
});

describe("run draft enumeration", () => {
  it("pages past the first 100 drafts instead of hiding later proposals", async () => {
    const storage = memoryStorage();
    for (let index = 0; index < 105; index += 1) {
      const createdAt = new Date(Date.UTC(2026, 0, 1, 0, 0, index));
      storage.rows.set(
        `draft-${String(index).padStart(3, "0")}`,
        baseDraft({
          id: `draft-${String(index).padStart(3, "0")}`,
          createdAt,
          updatedAt: createdAt,
        }),
      );
    }
    const listDrafts = vi.fn(
      async (
        _orgId: string,
        _filters: unknown,
        page: { limit: number; position: readonly [string, string] | null },
      ) => {
        const rows = [...storage.rows.values()]
          .sort(
            (left, right) =>
              right.createdAt.getTime() - left.createdAt.getTime() ||
              right.id.localeCompare(left.id),
          )
          .map((row) => ({ ...row, cursorCreatedAt: row.createdAt.toISOString() }));
        const after = page.position
          ? rows.filter(
              (row) =>
                row.cursorCreatedAt < page.position![0] ||
                (row.cursorCreatedAt === page.position![0] && row.id < page.position![1]),
            )
          : rows;
        return after.slice(0, page.limit + 1);
      },
    );
    storage.listDrafts = listDrafts as never;
    const service = createAgentDraftService({ storage, appliers: {} });

    const drafts = await service.listAllForTask("org-1", "task-1");

    expect(drafts).toHaveLength(105);
    expect(new Set(drafts.map((draft) => draft.id)).size).toBe(105);
    expect(listDrafts).toHaveBeenCalledTimes(2);
  });
});
