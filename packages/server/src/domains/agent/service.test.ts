import { describe, expect, it, vi } from "vitest";
import type { AgentTaskDTO, AgentTaskStorage } from "./ports";
import { createAgentService } from "./service";

vi.mock("./queue", () => ({
  enqueueAgentTask: vi.fn(async () => {}),
}));

function taskRow(overrides: Partial<AgentTaskDTO> = {}): AgentTaskDTO {
  return {
    id: "task-1",
    orgId: "org-1",
    type: "generate_content",
    status: "completed",
    prompt: "Write copy",
    input: {},
    output: { title: "Hello" },
    error: null,
    model: "gpt-test",
    providerId: null,
    credentialId: null,
    funding: null,
    tokens: 42,
    registeredAgentId: "agent-row-1",
    createdBy: {
      actorType: "human",
      actorId: "user-creator",
      onBehalfOf: null,
      at: new Date("2026-08-01T12:00:00Z"),
    },
    approvedBy: null,
    rejectedBy: null,
    createdAt: new Date("2026-08-01T12:00:00Z"),
    updatedAt: new Date("2026-08-01T12:05:00Z"),
    ...overrides,
  };
}

describe("createAgentService audit", () => {
  it("persists approvedBy when a human approves a completed task", async () => {
    const update = vi.fn(async (_orgId, _id, patch) =>
      taskRow({ status: "approved", approvedBy: patch.approvedBy ?? null }),
    );
    const storage = {
      findById: vi.fn(async () => taskRow()),
      update,
    } as unknown as AgentTaskStorage;

    const service = createAgentService(storage);
    const saved = await service.approve("org-1", "task-1", {
      actorType: "human",
      actorId: "user-reviewer",
    });

    expect(update).toHaveBeenCalledWith(
      "org-1",
      "task-1",
      expect.objectContaining({
        status: "approved",
        approvedBy: expect.objectContaining({
          actorType: "human",
          actorId: "user-reviewer",
        }),
        rejectedBy: null,
      }),
    );
    expect(saved.status).toBe("approved");
    expect(saved.approvedBy?.actorId).toBe("user-reviewer");
  });
});

describe("createAgentService without the deleted old budget authority", () => {
  it("creates a run without a monthly-budget check or warning; the llm seam enforces limits", async () => {
    const create = vi.fn(async (_orgId: string, dto: Partial<AgentTaskDTO>) =>
      taskRow({ ...dto, id: "task-new" }),
    );
    const storage = { create } as unknown as AgentTaskStorage;
    // No old `policy`/`warn` deps exist any more; a service without the llm seam still creates the
    // run (unit/legacy callers), and no org-budget or per-type monthly allowance is consulted.
    await createAgentService(storage).create("org-1", {
      type: "generate_content",
      prompt: "Write copy",
    });
    expect(create).toHaveBeenCalledTimes(1);
  });
});
