import { describe, expect, it, vi } from "vitest";
import type { AgentTaskDTO, AgentTaskStorage } from "./ports";
import { createAgentService } from "./service";

vi.mock("./queue", () => ({
  getAgentQueue: () => ({ add: async () => {} }),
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

describe("createAgentService budget guard (SRV-EX-09)", () => {
  const budget = (spend: number) => ({
    policy: vi.fn(async () => ({
      runCeiling: 1000,
      monthlyBudget: 1000,
      warnAtPercent: 80,
      inflightOnExhaustion: "stop" as const,
    })),
    spend,
  });

  const storageWithSpend = (spend: number) =>
    ({
      create: vi.fn(async (_orgId, dto) => taskRow(dto as Partial<AgentTaskDTO>)),
      sumTokensSince: vi.fn(async () => spend),
    }) as unknown as AgentTaskStorage;

  it("refuses a new run when the period budget is exhausted, and does not create it", async () => {
    const warn = vi.fn(async () => {});
    const storage = storageWithSpend(1000);
    const { policy } = budget(1000);
    const service = createAgentService(storage, { policy, warn });

    await expect(
      service.create("org-1", { type: "generate_content", prompt: "Write copy" }),
    ).rejects.toThrow(/budget for this period is exhausted/);
    // No enqueue, no row: the refusal happens before anything is written.
    expect(
      (storage as unknown as { create: ReturnType<typeof vi.fn> }).create,
    ).not.toHaveBeenCalled();
  });

  it("warns past the threshold but still creates the run", async () => {
    const warn = vi.fn(async () => {});
    const storage = storageWithSpend(800);
    const { policy } = budget(800);
    const service = createAgentService(storage, { policy, warn });

    await service.create("org-1", { type: "generate_content", prompt: "Write copy" });

    expect(warn).toHaveBeenCalledWith("org-1", expect.objectContaining({ spend: 800 }));
    expect((storage as unknown as { create: ReturnType<typeof vi.fn> }).create).toHaveBeenCalled();
  });

  it("does nothing extra under the threshold, and works without a guard at all", async () => {
    const warn = vi.fn(async () => {});
    const storage = storageWithSpend(10);
    const { policy } = budget(10);
    await createAgentService(storage, { policy, warn }).create("org-1", {
      type: "generate_content",
      prompt: "Write copy",
    });
    expect(warn).not.toHaveBeenCalled();

    // A service built without budget deps keeps working: tests and one-off scripts do not need ceilings.
    const bare = storageWithSpend(10);
    await createAgentService(bare).create("org-1", {
      type: "generate_content",
      prompt: "Write copy",
    });
    expect((bare as unknown as { create: ReturnType<typeof vi.fn> }).create).toHaveBeenCalled();
  });
});
