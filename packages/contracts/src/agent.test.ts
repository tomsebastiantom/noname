import { describe, expect, it } from "vitest";
import {
  AGENT_CATALOGUE,
  AGENT_DRAFT_KINDS,
  agentCatalogueDtoSchema,
  agentDraftDiffDtoSchema,
  agentDraftDtoSchema,
  agentKillSwitchDtoSchema,
  agentRouteTable,
  agentTaskDtoSchema,
  agentTaskRejectionDtoSchema,
  registeredAgentDtoSchema,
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
  tokens: 120,
  registeredAgentId: "agent-1",
  createdBy: {
    actorType: "human",
    actorId: "user-1",
    onBehalfOf: null,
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
      updatedBy: "user-1",
      updatedAt: "2026-12-05T00:00:00.000Z",
    };
    expect(agentKillSwitchDtoSchema.safeParse(row).success).toBe(true);
    expect(agentKillSwitchDtoSchema.safeParse({ ...row, scope: "global" }).success).toBe(false);
  });
});
