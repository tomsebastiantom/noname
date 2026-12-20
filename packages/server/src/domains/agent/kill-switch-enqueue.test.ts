import { describe, expect, it, vi } from "vitest";
import type { AgentTaskDTO, AgentTaskStorage } from "./ports";
import { createAgentService } from "./service";

/**
 * The enqueue-time half of F2: a stopped tenant or agent produces no row and no queue item.
 *
 * On `13b0ca44` `createAgentService` had no kill-switch dependency at all, so these cases cannot pass there.
 */
vi.mock("./queue", () => ({
  enqueueAgentTask: vi.fn(async () => {}),
}));

function taskRow(overrides: Partial<AgentTaskDTO> = {}): AgentTaskDTO {
  return {
    id: "task-1",
    orgId: "org-1",
    type: "generate_content",
    status: "pending",
    prompt: "Write copy",
    input: {},
    output: null,
    error: null,
    model: null,
    tokens: null,
    registeredAgentId: null,
    createdBy: null,
    approvedBy: null,
    rejectedBy: null,
    heartbeatAt: null,
    createdAt: new Date("2026-12-05T00:00:00Z"),
    updatedAt: new Date("2026-12-05T00:00:00Z"),
    ...overrides,
  };
}

function storage(): AgentTaskStorage & { create: ReturnType<typeof vi.fn> } {
  return {
    create: vi.fn(async (_orgId, dto: AgentTaskDTO) => dto),
    findById: vi.fn(async () => null),
    list: vi.fn(async () => []),
    update: vi.fn(async () => taskRow()),
    heartbeat: vi.fn(async () => {}),
    reclaimStale: vi.fn(async () => []),
    recordToolApproval: vi.fn(),
    sumTokensSince: vi.fn(async () => 0),
    parkForApproval: vi.fn(async () => true),
    resumeFromApproval: vi.fn(async () => {}),
    approvedTools: vi.fn(async () => []),
    listToolApprovals: vi.fn(async () => []),
    rejectedTools: vi.fn(async () => []),
  } as unknown as AgentTaskStorage & { create: ReturnType<typeof vi.fn> };
}

const TENANT_STOP = { scope: "tenant" as const, agentId: null, reason: "incident" };

describe("createAgentService kill switch", () => {
  it("refuses before writing when the tenant switch is on, and audits the refusal", async () => {
    const db = storage();
    const auditBlocked = vi.fn(async () => {});
    const service = createAgentService(db, undefined, () => new Date(), {
      check: vi.fn(async () => TENANT_STOP),
      auditBlocked,
    });

    await expect(
      service.create("org-1", { type: "generate_content", prompt: "Write copy" }),
    ).rejects.toMatchObject({ code: "AGENT_PAUSED", httpStatus: 403 });

    expect(db.create).not.toHaveBeenCalled();
    expect(auditBlocked).toHaveBeenCalledWith({
      orgId: "org-1",
      stop: TENANT_STOP,
      phase: "enqueue",
    });
  });

  it("refuses a run for the stopped agent only, and lets the rest of the tenant run", async () => {
    const db = storage();
    const check = vi.fn(async (_orgId: string, agentId: string | null) =>
      agentId === "agent-1"
        ? { scope: "agent" as const, agentId: "agent-1", reason: "bad tool use" }
        : null,
    );
    const service = createAgentService(db, undefined, () => new Date(), {
      check,
      auditBlocked: vi.fn(async () => {}),
    });

    await expect(
      service.create("org-1", {
        type: "orchestrate",
        prompt: "Draft an automation",
        registeredAgentId: "agent-1",
      }),
    ).rejects.toMatchObject({ code: "AGENT_PAUSED" });

    await service.create("org-1", {
      type: "orchestrate",
      prompt: "Draft an automation",
      registeredAgentId: "agent-2",
    });
    expect(db.create).toHaveBeenCalledTimes(1);
  });

  it("fails closed when the switch cannot be read: no row, no queue, 503", async () => {
    const db = storage();
    const auditBlocked = vi.fn(async () => {});
    const service = createAgentService(db, undefined, () => new Date(), {
      check: vi.fn(async () => {
        throw new Error("db down");
      }),
      auditBlocked,
    });

    await expect(
      service.create("org-1", { type: "generate_content", prompt: "Write copy" }),
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE", httpStatus: 503 });

    expect(db.create).not.toHaveBeenCalled();
    expect(auditBlocked).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        stop: expect.objectContaining({
          scope: "tenant",
          reason: expect.stringMatching(/could not be read/),
        }),
      }),
    );
  });

  it("keeps the current behaviour when no switch exists", async () => {
    const db = storage();
    const service = createAgentService(db, undefined, () => new Date(), {
      check: vi.fn(async () => null),
      auditBlocked: vi.fn(async () => {}),
    });

    const created = await service.create("org-1", {
      type: "generate_content",
      prompt: "Write copy",
    });
    expect(created.orgId).toBe("org-1");
    expect(db.create).toHaveBeenCalledTimes(1);
  });
});
