import { describe, expect, it } from "vitest";
import {
  agentRouteTable,
  agentTaskDtoSchema,
  agentTaskRejectionDtoSchema,
  registeredAgentDtoSchema,
} from "./agent";

/**
 * The agent wire shapes (CON-01).
 *
 * Shape pins: the routes parsed only after this change. Two things are pinned because both were wrong on the first attempt — the
 * descriptor paths (following the release/machines lesson) and the rejection payload, whose \`revertedLayouts\` are restored specs,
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
});
