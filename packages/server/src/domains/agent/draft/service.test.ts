import { PERMISSIONS, type WriteAudit } from "@noname/auth";
import { describe, expect, it, vi } from "vitest";
import type { AgentDraftApplier } from "./appliers";
import { hashAgentDraftValue } from "./diff";
import type { AgentDraftDTO, AgentDraftStorage } from "./ports";
import { createAgentDraftService } from "./service";

/**
 * The draft lifecycle (F1): proposal → review → apply/reject.
 *
 * Every case here fails on `13b0ca44` — there was no drafts table, no review DTO and no apply transition. They pin
 * the four properties the feature is for: an agent proposes rather than writes, apply uses the reviewer's identity,
 * a changed target is refused, and the audit says who did what.
 */
const HUMAN_AUDIT: WriteAudit = { actorType: "human", actorId: "user-1" };
const ACTOR = {
  userId: "user-1",
  permissions: [PERMISSIONS.LAYOUT_DRAFT_WRITE, PERMISSIONS.MACHINES_DEFINE],
};

function memoryStorage(): AgentDraftStorage & {
  rows: Map<string, AgentDraftDTO>;
  claimed: Set<string>;
} {
  const rows = new Map<string, AgentDraftDTO>();
  const claimed = new Set<string>();
  return {
    rows,
    claimed,
    async createDraft(_orgId, input) {
      rows.set(input.id, { ...input });
      return { ...input };
    },
    async findDraftById(orgId, id) {
      const row = rows.get(id);
      return row && row.orgId === orgId ? { ...row } : null;
    },
    async listDrafts(orgId) {
      return [...rows.values()].filter((row) => row.orgId === orgId).map((row) => ({ ...row }));
    },
    async updateDraft(_orgId, id, patch) {
      const row = rows.get(id);
      if (!row) throw new Error("missing");
      const next = { ...row, ...patch, updatedAt: new Date() };
      rows.set(id, next);
      return { ...next };
    },
    async claimDraftApply(_orgId, id) {
      if (claimed.has(id)) return null;
      const row = rows.get(id);
      if (!row || !["draft", "approved"].includes(row.status)) return null;
      claimed.add(id);
      return { ...row };
    },
    async releaseDraftApply(_orgId, id) {
      claimed.delete(id);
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

describe("proposal", () => {
  it("records the catalogue kind and the hash of the live value it was based on", async () => {
    const storage = memoryStorage();
    const base = { root: "old" };
    const machineApplier = applier({
      kind: "machine",
      permission: PERMISSIONS.MACHINES_DEFINE,
      snapshot: vi.fn(async () => base),
    });
    const service = createAgentDraftService({ storage, appliers: { machine: machineApplier } });

    const created = await service.create(
      "org-1",
      {
        kind: "machine",
        agentType: "automation",
        summary: "Define receipt-flow",
        payload: { name: "receipt-flow" },
        taskId: "task-1",
      },
      { actorType: "agent", actorId: "agent-1", taskId: "task-1" },
    );

    expect(created.status).toBe("draft");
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

    // automation may not propose a layout either; the vocabulary is per agent, not global.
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
  it("writes through the applier with the reviewer's audit and records the applied ref", async () => {
    const storage = memoryStorage();
    const layout = applier();
    const evidence = vi.fn(async () => ({}));
    const service = createAgentDraftService({
      storage,
      appliers: { layout },
      evidence,
    });
    const created = await service.create(
      "org-1",
      { kind: "layout", summary: "hero", payload: baseDraft().payload },
      { actorType: "agent", actorId: "agent-1" },
    );

    const applied = await service.apply("org-1", created.id, ACTOR, HUMAN_AUDIT);

    expect(layout.apply).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: "org-1", audit: HUMAN_AUDIT }),
    );
    expect(applied.status).toBe("applied");
    expect(applied.appliedRef).toBe("layout-1");
    expect(applied.appliedBy).toMatchObject({ actorType: "human", actorId: "user-1" });
    expect(evidence).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "agent.draft.applied",
        actorId: "user-1",
        metadata: expect.objectContaining({ appliedRef: "layout-1" }),
      }),
    );
  });

  it("refuses without the human route's permission and writes nothing", async () => {
    const storage = memoryStorage();
    const layout = applier();
    const service = createAgentDraftService({ storage, appliers: { layout } });
    const created = await service.create("org-1", {
      kind: "layout",
      summary: "hero",
      payload: baseDraft().payload,
    });

    await expect(
      service.apply(
        "org-1",
        created.id,
        { userId: "user-2", permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE] },
        HUMAN_AUDIT,
      ),
    ).rejects.toThrow(/requires layout:draft_write/);
    expect(layout.apply).not.toHaveBeenCalled();
    expect(storage.rows.get(created.id)?.status).toBe("draft");
  });

  it("refuses a drifted draft unless forced, and applies it when forced", async () => {
    const storage = memoryStorage();
    const base = { root: "old" };
    const layout = applier({
      snapshot: vi.fn(async () => ({ root: "edited-by-someone-else" })),
    });
    const service = createAgentDraftService({ storage, appliers: { layout } });
    // Stored base is the value the agent saw; live has moved since.
    storage.rows.set(
      "draft-1",
      baseDraft({
        id: "draft-1",
        baseHash: hashAgentDraftValue(base),
        payload: { spec: { root: "new" } },
      }),
    );

    await expect(service.apply("org-1", "draft-1", ACTOR, HUMAN_AUDIT)).rejects.toThrow(
      /changed since this draft was proposed/,
    );
    expect(layout.apply).not.toHaveBeenCalled();

    const applied = await service.apply("org-1", "draft-1", ACTOR, HUMAN_AUDIT, { force: true });
    expect(applied.status).toBe("applied");
    expect(layout.apply).toHaveBeenCalled();
  });

  it("refuses a second apply while the first has the claim", async () => {
    const storage = memoryStorage();
    const layout = applier();
    const service = createAgentDraftService({ storage, appliers: { layout } });
    storage.rows.set("draft-1", baseDraft({ id: "draft-1" }));
    storage.claimed.add("draft-1");

    await expect(service.apply("org-1", "draft-1", ACTOR, HUMAN_AUDIT)).rejects.toThrow(
      /already in progress/,
    );
    expect(layout.apply).not.toHaveBeenCalled();
  });

  it("gives the claim back when the write fails, so review can retry", async () => {
    const storage = memoryStorage();
    const layout = applier({
      apply: vi.fn(async () => {
        throw new Error("domain write failed");
      }),
    });
    const service = createAgentDraftService({ storage, appliers: { layout } });
    storage.rows.set("draft-1", baseDraft({ id: "draft-1" }));

    await expect(service.apply("org-1", "draft-1", ACTOR, HUMAN_AUDIT)).rejects.toThrow(
      /domain write failed/,
    );
    expect(storage.claimed.has("draft-1")).toBe(false);
    expect(storage.rows.get("draft-1")?.status).toBe("draft");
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
    storage.rows.set("draft-1", baseDraft({ id: "draft-1" }));

    await expect(denied.apply("org-1", "draft-1", ACTOR, HUMAN_AUDIT)).rejects.toThrow(
      /cannot edit this document/,
    );
    expect(layout.apply).not.toHaveBeenCalled();
  });

  it("refuses rather than skipping the document check when it is not wired", async () => {
    const storage = memoryStorage();
    const layout = applier({ targetDocumentId: vi.fn(() => "layout-1") });
    const service = createAgentDraftService({ storage, appliers: { layout } });
    storage.rows.set("draft-1", baseDraft({ id: "draft-1" }));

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
      baseDraft({ id: "draft-1", kind: "audience", payload: { audienceKey: "x" } }),
    );

    await expect(service.apply("org-1", "draft-1", ACTOR, HUMAN_AUDIT)).rejects.toThrow(
      /not wired on this deployment/,
    );
  });
});

describe("review and rejection", () => {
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
    storage.rows.set("draft-1", baseDraft({ id: "draft-1" }));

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

  it("approves as a review decision and then applies", async () => {
    const storage = memoryStorage();
    const layout = applier();
    const service = createAgentDraftService({ storage, appliers: { layout } });
    storage.rows.set("draft-1", baseDraft({ id: "draft-1" }));

    const approved = await service.approve("org-1", "draft-1", ACTOR, HUMAN_AUDIT);
    expect(approved.status).toBe("approved");
    expect(approved.approvedBy).toMatchObject({ actorId: "user-1" });

    const applied = await service.apply("org-1", "draft-1", ACTOR, HUMAN_AUDIT);
    expect(applied.status).toBe("applied");
  });

  it("refuses to review a draft that is already applied", async () => {
    const storage = memoryStorage();
    const service = createAgentDraftService({ storage, appliers: { layout: applier() } });
    storage.rows.set("draft-1", baseDraft({ id: "draft-1", status: "applied" }));

    await expect(service.reject("org-1", "draft-1", ACTOR, HUMAN_AUDIT)).rejects.toThrow(
      /not reviewable/,
    );
  });
});
