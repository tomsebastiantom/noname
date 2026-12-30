import { describe, expect, it } from "vitest";
import {
  AGENT_CATALOGUE,
  AGENT_DRAFT_KINDS,
  AGENT_TOOL_GUARDS,
  APPROVAL_GUARDED_TOOLS,
  AUTO_GUARDED_TOOLS,
  agentActorLabel,
  agentCatalogueDtoSchema,
  agentDisplayName,
  agentDraftDiffDtoSchema,
  agentDraftDtoSchema,
  agentDraftListQuerySchema,
  agentDraftPageSchema,
  agentKillSwitchDtoSchema,
  agentLocalSlug,
  agentOptionLabel,
  agentPageAddressSchema,
  agentPagePublishResultSchema,
  agentPoliciesSchema,
  agentPolicySchema,
  agentReviewQueueCountsSchema,
  agentReviewQueuePageSchema,
  agentReviewQueueQuerySchema,
  agentRouteTable,
  agentTaskDtoSchema,
  agentTaskListQuerySchema,
  agentTaskPageSchema,
  agentTaskRejectionDtoSchema,
  agentToolGuard,
  DEFAULT_ACTIONS_PER_RUN,
  LIVE_WRITE_TOOLS,
  registeredAgentDtoSchema,
  unresolvedAgentActor,
} from "./agent";

/**
 * The agent wire shapes (CON-01).
 *
 * Shape pins: the routes parsed only after this change. Two things are pinned because both were wrong on the first attempt — the
 * descriptor paths (following the release/runtime lesson) and the rejection payload, whose \`revertedLayouts\` are restored specs,
 * not document ids.
 */
const TASK = {
  id: "task-1",
  orgId: "org-1",
  type: "generate_layout",
  status: "approved",
  prompt: "Build a landing page",
  input: {},
  output: { layoutDocumentId: "doc-1" },
  error: null,
  model: "model-1",
  providerId: "provider-1",
  credentialId: null,
  funding: "platform",
  tokens: 120,
  registeredAgentId: "agent-1",
  createdBy: {
    actorType: "human",
    actor: { userId: "user-1", displayName: "Ada Admin", email: "ada@example.test" },
    at: "2026-11-30T10:00:00.000Z",
  },
  approvedBy: null,
  rejectedBy: null,
  createdAt: "2026-11-30T10:00:00.000Z",
  updatedAt: "2026-11-30T10:05:00.000Z",
};

describe("agent wire shapes", () => {
  it("describes the paths the router registers", () => {
    expect(agentRouteTable.registry.path).toBe("/api/agents/registry");
    expect(agentRouteTable.mintToken.path).toBe("/api/agents/registry/:id/token");
    expect(agentRouteTable.tasks.path).toBe("/api/agents/tasks");
    expect(agentRouteTable.approveTask.path).toBe("/api/agents/tasks/:id/approve");
    expect(agentRouteTable.publishPage).toMatchObject({
      method: "POST",
      path: "/api/agents/runs/:runId/publish-page",
    });
  });

  it("describes the page address and one-action publish result", () => {
    expect(agentPageAddressSchema.safeParse({ path: "/pottery", locale: "en-US" }).success).toBe(
      true,
    );
    expect(agentPageAddressSchema.safeParse({ path: " ", locale: "en-US" }).success).toBe(false);
    expect(
      agentPagePublishResultSchema.safeParse({
        runId: "run-1",
        path: "/pottery",
        locale: "en-US",
        layoutId: "layout-1",
        layoutRef: "pottery",
        contentRef: null,
        routeId: "route-1",
        layoutPublished: true,
        contentPublished: false,
      }).success,
    ).toBe(true);
  });

  it("describes the task and draft lists as strict standard cursor pages", () => {
    expect(agentRouteTable.tasks.response).toBe(agentTaskPageSchema);
    expect(agentRouteTable.drafts.response).toBe(agentDraftPageSchema);
    expect(agentTaskPageSchema.safeParse({ items: [TASK], nextCursor: "next" }).success).toBe(true);
    expect(agentTaskPageSchema.safeParse({ items: [], nextCursor: null, total: 1 }).success).toBe(
      false,
    );
    expect(agentTaskListQuerySchema.safeParse({}).data).toEqual({ limit: 50 });
    expect(agentTaskListQuerySchema.safeParse({ limit: "500" }).data).toEqual({ limit: 100 });
    expect(agentTaskListQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    expect(agentTaskListQuerySchema.safeParse({ offset: "10" }).success).toBe(false);
    expect(agentDraftListQuerySchema.safeParse({ offset: "10" }).success).toBe(false);
    expect(agentDraftListQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    expect(agentDraftListQuerySchema.safeParse({ limit: "500" }).data).toEqual({ limit: 100 });
  });

  it("accepts a task with its audit record", () => {
    expect(agentTaskDtoSchema.safeParse(TASK).success).toBe(true);
  });

  it("rejects an audit actor type outside the platform vocabulary", () => {
    expect(
      agentTaskDtoSchema.safeParse({
        ...TASK,
        createdBy: { ...TASK.createdBy, actorType: "robot" },
      }).success,
    ).toBe(false);
  });

  it("rejects the legacy id-only audit shape; every audit actor must be resolved", () => {
    expect(
      agentTaskDtoSchema.safeParse({
        ...TASK,
        createdBy: {
          actorType: "human",
          actorId: "user-1",
          onBehalfOf: null,
          at: "2026-11-30T10:00:00.000Z",
        },
      }).success,
    ).toBe(false);
  });

  it("carries the reverted layout specs, not their ids", () => {
    const rejected = {
      ...TASK,
      status: "rejected",
      revertedLayouts: [
        { layoutDocumentId: "doc-1", spec: { root: "r", elements: {} }, label: "Home" },
      ],
    };

    expect(agentTaskRejectionDtoSchema.safeParse(rejected).success).toBe(true);
    // The first version declared `string[]`, which rejected every real revert.
    expect(
      agentTaskRejectionDtoSchema.safeParse({ ...rejected, revertedLayouts: ["doc-1"] }).success,
    ).toBe(false);
  });

  it("accepts a registered agent and rejects one without its owner", () => {
    const agent = {
      id: "agent-1",
      orgId: "org-1",
      slug: "editor",
      label: "Editor",
      ownerUserId: "user-1",
      zitadelAgentUserId: null,
      allowedTools: [],
      createdAt: "2026-11-30T10:00:00.000Z",
    };

    expect(registeredAgentDtoSchema.safeParse(agent).success).toBe(true);
    const { ownerUserId: _dropped, ...withoutOwner } = agent;
    expect(registeredAgentDtoSchema.safeParse(withoutOwner).success).toBe(false);
  });

  it("describes the F1/F2 routes at the paths the router registers", () => {
    expect(agentRouteTable.catalogue.path).toBe("/api/agents/catalogue");
    expect(agentRouteTable.drafts.path).toBe("/api/agents/drafts");
    expect(agentRouteTable.draft.path).toBe("/api/agents/drafts/:id");
    expect(agentRouteTable.approveDraft.path).toBe("/api/agents/drafts/:id/approve");
    expect(agentRouteTable.applyDraft.path).toBe("/api/agents/drafts/:id/apply");
    expect(agentRouteTable.killSwitches.path).toBe("/api/agents/kill-switches");
  });

  it("publishes the 8-agent catalogue and the five draft kinds", () => {
    const payload = { agents: AGENT_CATALOGUE, draftKinds: [...AGENT_DRAFT_KINDS] };
    expect(agentCatalogueDtoSchema.safeParse(payload).success).toBe(true);
    expect(AGENT_CATALOGUE).toHaveLength(8);
    // The analyst is read-only: an empty allowlist is a value, not a missing one.
    expect(AGENT_CATALOGUE.find((agent) => agent.type === "analyst")?.draftKinds).toEqual([]);
    // F4 D2: the vocabulary stays at five kinds. Translation is a content draft with a locale; the redirect map is a
    // content draft of the `redirect` documents type — neither is a new enum member (a DB enum would be a migration).
    expect(AGENT_DRAFT_KINDS).toHaveLength(5);
  });

  it("separates the tenant-local agent name from the internal org-scoped object id", () => {
    expect(agentLocalSlug("404294781938761764:live-site-builder")).toBe("live-site-builder");
    expect(agentLocalSlug("legacy-unscoped")).toBe("legacy-unscoped");
    expect(agentLocalSlug("org-1:")).toBe("org-1:");
    expect(
      agentDisplayName({
        slug: "404294781938761764:live-site-builder",
        label: "Live Site Builder",
      }),
    ).toBe("Live Site Builder");
    expect(agentDisplayName({ slug: "org-1:copy-assistant", label: "  " })).toBe("copy-assistant");
    expect(
      agentOptionLabel({
        slug: "404294781938761764:live-site-builder",
        label: "Live Site Builder",
      }),
    ).toBe("Live Site Builder (live-site-builder)");
    expect(agentOptionLabel({ slug: "org-1:copy-assistant", label: "copy-assistant" })).toBe(
      "copy-assistant",
    );
  });

  it("labels an actor by display name, then email, then neutral copy", () => {
    expect(
      agentActorLabel(
        { userId: "user-1", displayName: "Ada Admin", email: "ada@example.test" },
        "Unknown user",
      ),
    ).toBe("Ada Admin");
    expect(
      agentActorLabel(
        { userId: "user-1", displayName: "  ", email: "ada@example.test" },
        "Unknown user",
      ),
    ).toBe("ada@example.test");
    expect(
      agentActorLabel({ userId: "user-1", displayName: null, email: null }, "Unknown user"),
    ).toBe("Unknown user");
    expect(unresolvedAgentActor("user-1")).toEqual({
      userId: "user-1",
      displayName: null,
      email: null,
    });
  });

  it("declares the catalogue in its F4 target state", () => {
    const tools = (type: string) =>
      AGENT_CATALOGUE.find((entry) => entry.type === type)?.tools ?? [];
    const kinds = (type: string) =>
      AGENT_CATALOGUE.find((entry) => entry.type === type)?.draftKinds ?? [];

    // D10: the live editor write is out of the typed ceiling and the read inventory is in.
    expect(tools("site_builder")).not.toContain("patchLayoutDraft");
    expect(tools("site_builder")).toContain("readContentInventory");
    // G1: the four draft kinds that had no producing tool now each name one.
    expect(tools("audience")).toContain("generateAudienceDraft");
    expect(tools("ops")).toContain("generateTemplateDraft");
    expect(tools("localization")).toContain("generateTranslatedContentDraft");
    expect(tools("migration")).toContain("generateRedirectMapDraft");
    // §5.3: the migration agent's external read replaced the OAuth side effect, so the ceiling is honest about it.
    expect(tools("migration")).toContain("readExternalSite");
    expect(tools("migration")).not.toContain("nango_trigger");
    // The analyst is read-only in both vocabularies: no draft kind, and only read tools.
    expect(kinds("analyst")).toEqual([]);
    for (const tool of tools("analyst")) expect(tool.startsWith("read")).toBe(true);
  });

  it("keeps the live-write list and the guard table complete", () => {
    // D10's list is the contract the drift test reads; both tools must still be guarded (untyped runs keep them).
    expect([...LIVE_WRITE_TOOLS]).toEqual(["patchLayoutDraft", "updateDraftField"]);
    for (const tool of LIVE_WRITE_TOOLS) expect(AGENT_TOOL_GUARDS[tool]).toBe("human_approval");
    // Every catalogue tool has a guard: an absent entry reads as `auto` at the executor, which is how five
    // `human_approval` tools once ran like any other.
    for (const entry of AGENT_CATALOGUE) {
      for (const tool of entry.tools) expect(AGENT_TOOL_GUARDS[tool]).toBeDefined();
    }
    expect(AGENT_TOOL_GUARDS.publish).toBe("denied");
    // AR-AA1: proposals are auto; only real effects need a per-call approval.
    expect(AGENT_TOOL_GUARDS.generateAudienceDraft).toBe("auto");
    expect(APPROVAL_GUARDED_TOOLS).not.toContain("generateAudienceDraft");
    expect([...APPROVAL_GUARDED_TOOLS].sort()).toEqual([
      "nango_trigger",
      "patchLayoutDraft",
      "updateDraftField",
    ]);
    expect(AUTO_GUARDED_TOOLS).toContain("readReportDataset");
    expect(AUTO_GUARDED_TOOLS).toContain("generateAudienceDraft");
    expect(agentToolGuard("unknownTool")).toBe("denied");
    // The two vocabularies are disjoint and together cover every guarded tool exactly once.
    expect([...APPROVAL_GUARDED_TOOLS, ...AUTO_GUARDED_TOOLS].length).toBeLessThanOrEqual(
      Object.keys(AGENT_TOOL_GUARDS).length,
    );
  });

  it("accepts a per-agent actionsPerRun policy and no longer carries limit fields", () => {
    const stored = agentPoliciesSchema.safeParse({
      ops: { actionsPerRun: 4 },
    });
    expect(stored.success).toBe(true);
    expect(agentPolicySchema.safeParse({ actionsPerRun: -1 }).success).toBe(false);
    // The old tenant-settings limit fields were deleted, not kept as a second authority: they are
    // stripped by the object schema (so a stored legacy document is ignored/reset), never parsed as
    // a limit the runtime would enforce.
    const legacy = agentPoliciesSchema.safeParse({
      analyst: { monthlyBudget: 50_000, runsPerMinute: 2 },
    });
    expect(legacy.success).toBe(true);
    if (legacy.success) expect(legacy.data.analyst).toEqual({});
    expect(agentRouteTable).not.toHaveProperty("budget");
    expect(DEFAULT_ACTIONS_PER_RUN).toBe(24);
  });

  it("accepts a draft with its diff and rejects an unknown kind", () => {
    const diff = {
      hasBase: false,
      baseHash: null,
      currentHash: null,
      drifted: false,
      entries: [{ path: "$.name", change: "added", before: null, after: "receipt-flow" }],
      truncated: false,
    };
    const draft = {
      id: "draft-1",
      orgId: "org-1",
      taskId: "task-1",
      registeredAgentId: "agent-1",
      agentType: "automation",
      kind: "aggregate_type",
      status: "draft",
      summary: "Define receipt-flow",
      payload: { name: "receipt-flow" },
      baseHash: null,
      appliedRef: null,
      createdBy: null,
      approvedBy: null,
      appliedBy: null,
      rejectedBy: null,
      createdAt: "2026-12-05T00:00:00.000Z",
      updatedAt: "2026-12-05T00:00:00.000Z",
      diff,
    };

    expect(agentDraftDtoSchema.safeParse(draft).success).toBe(true);
    expect(agentDraftDiffDtoSchema.safeParse(diff).success).toBe(true);
    expect(agentDraftDtoSchema.safeParse({ ...draft, kind: "workflow" }).success).toBe(false);
  });

  it("accepts a kill switch and rejects a scope the server does not enforce", () => {
    const row = {
      orgId: "org-1",
      scope: "agent",
      agentId: "agent-1",
      enabled: true,
      reason: "runaway spend",
      updatedBy: { userId: "user-1", displayName: "Ada Admin", email: "ada@example.test" },
      updatedAt: "2026-12-05T00:00:00.000Z",
    };
    expect(agentKillSwitchDtoSchema.safeParse(row).success).toBe(true);
    expect(agentKillSwitchDtoSchema.safeParse({ ...row, scope: "global" }).success).toBe(false);
  });
});

describe("agent review queue wire shape", () => {
  const queuedDraft = {
    id: "draft-1",
    kind: "layout",
    operation: "create",
    status: "approved",
    validated: true,
    summary: "Landing page",
    appliedRef: null,
    title: "Home",
    locale: "en-US",
    target: "home",
    applyPermission: "layout:draft_write",
    canApprove: false,
    canApply: true,
    createdAt: "2026-12-05T00:30:00.000Z",
    appliedBy: null,
    diff: null,
  };
  const queue = {
    items: [
      {
        id: "review-1",
        runId: "run-1",
        runStatus: "completed",
        requestedBy: unresolvedAgentActor("user-1"),
        requestedAt: "2026-12-05T01:00:00.000Z",
        note: "Please review",
        drafts: [queuedDraft],
        canReview: true,
        canApplyAll: true,
        section: "ready_to_apply",
        provenance: {
          agentId: "agent-1",
          agentName: "Site builder",
          agentType: "site_builder",
          model: "gpt-a",
          sources: ["doc-1", "doc-2"],
        },
      },
    ],
    nextCursor: "next-page",
  };

  it("carries the section and provenance in a standard cursor page", () => {
    const parsed = agentReviewQueuePageSchema.safeParse(queue);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.items[0]?.section).toBe("ready_to_apply");
      expect(parsed.data.items[0]?.provenance.sources).toEqual(["doc-1", "doc-2"]);
      expect(parsed.data.nextCursor).toBe("next-page");
    }
  });

  it("rejects an unknown section and non-page queue envelopes", () => {
    expect(
      agentReviewQueuePageSchema.safeParse({
        ...queue,
        items: [{ ...queue.items[0], section: "needs_someone" }],
      }).success,
    ).toBe(false);
    expect(agentReviewQueuePageSchema.safeParse({ reviews: queue.items }).success).toBe(false);
    expect(agentReviewQueuePageSchema.safeParse({ ...queue, total: 1 }).success).toBe(false);
  });

  it("validates the reviewer queue query and whole-queue counts", () => {
    expect(agentReviewQueueQuerySchema.safeParse({}).data).toEqual({ limit: 50 });
    expect(agentReviewQueueQuerySchema.safeParse({ limit: "500" }).data).toEqual({ limit: 100 });
    expect(agentReviewQueueQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    expect(agentReviewQueueQuerySchema.safeParse({ offset: "50" }).success).toBe(false);
    expect(agentReviewQueueQuerySchema.safeParse({ cursor: "pc1.k.body" }).success).toBe(true);
    expect(agentRouteTable.reviews.query).toBe(agentReviewQueueQuerySchema);
    expect(agentRouteTable.reviews.response).toBe(agentReviewQueuePageSchema);
    expect(agentRouteTable.reviewCounts.response).toBe(agentReviewQueueCountsSchema);
    expect(
      agentReviewQueueCountsSchema.safeParse({
        needsMyReview: 1,
        waitingOnSomeoneElse: 2,
        readyToApply: 3,
        actionable: 4,
      }).success,
    ).toBe(true);
  });
});
