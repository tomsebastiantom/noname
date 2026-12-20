import { PERMISSIONS } from "@noname/auth";
import { COMMERCE_PERMISSION_KEYS } from "@noname/verticals/commerce";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HandlerRunInput, HandlerRunTree, RunRefRow } from "../run-tree";
import type { AgentTaskDTO, AgentTaskStorage } from "./ports";
import { enqueueAgentTask } from "./queue";
import { createAgentService } from "./service";

vi.mock("./queue", () => ({ enqueueAgentTask: vi.fn(async () => {}) }));

const ORG = "org-1";
const AGENT_ID = "11111111-1111-4111-8111-111111111111";
const permissions = [
  {
    permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE],
    verticalPermissions: [COMMERCE_PERMISSION_KEYS.ORDERS_VIEW],
  },
];
const expectedPermissions = [PERMISSIONS.CONTENT_DRAFT_WRITE, COMMERCE_PERMISSION_KEYS.ORDERS_VIEW];

function policy() {
  return {
    runCeiling: 1000,
    monthlyBudget: 100_000,
    warnAtPercent: 80,
    inflightOnExhaustion: "stop" as const,
  };
}

function budgetDeps() {
  return {
    policy: vi.fn(async () => policy()),
    warn: vi.fn(async () => {}),
    policyForAgentType: vi.fn(async () => ({
      runCeiling: 500,
      monthlyBudget: 100_000,
      actionsPerRun: 24,
      runsPerMinute: 6,
    })),
  };
}

function storageWith(create: ReturnType<typeof vi.fn>): AgentTaskStorage {
  const row = (dto: Partial<AgentTaskDTO>): AgentTaskDTO => ({
    id: dto.id ?? "task-1",
    orgId: ORG,
    type: "generate_layout",
    status: "pending",
    prompt: "A prompt",
    input: {},
    output: null,
    error: null,
    model: null,
    tokens: null,
    registeredAgentId: null,
    createdBy: null,
    approvedBy: null,
    rejectedBy: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    heartbeatAt: null,
    ...dto,
  });
  return {
    create: vi.fn(async (orgId, dto) => {
      await create(orgId, dto);
      return row(dto as Partial<AgentTaskDTO>);
    }),
    sumTokensSince: vi.fn(async () => 0),
    sumTokensSinceForAgentType: vi.fn(async () => 0),
  } as unknown as AgentTaskStorage;
}

function recordingRunTree(created: HandlerRunInput[]): HandlerRunTree {
  return {
    async create(input) {
      created.push(input);
      return {} as RunRefRow;
    },
  };
}

describe("agent task run-tree wiring (AR-B1)", () => {
  beforeEach(() => {
    vi.mocked(enqueueAgentTask).mockClear();
  });

  it("creates the agent run ref with the delegating user's grant and agent identity", async () => {
    const created: HandlerRunInput[] = [];
    const create = vi.fn(async () => {});
    const storage = storageWith(create);
    const service = createAgentService(
      storage,
      budgetDeps(),
      () => new Date("2026-12-19T12:00:00.000Z"),
      undefined,
      undefined,
      undefined,
      {
        runTree: recordingRunTree(created),
        agentTypeOf: async () => "site_builder",
        runToolsOf: async () => ["readDocument"],
      },
    );

    const task = await service.create(
      ORG,
      {
        type: "generate_layout",
        prompt: "A prompt",
        input: { targetLayoutDocumentId: "layout-1", actorGrant: permissions[0] },
        registeredAgentId: AGENT_ID,
      },
      { actorType: "human", actorId: "user-1" },
    );

    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      orgId: ORG,
      runId: task.id,
      kind: "agent",
      parentRunId: null,
      actor: {
        userId: "user-1",
        agent: { kind: "internal", id: "site_builder" },
        channel: "internal",
      },
      permissions: expectedPermissions,
      agentType: "site_builder",
      registeredAgentId: AGENT_ID,
      allowedTools: ["readDocument"],
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(enqueueAgentTask).toHaveBeenCalledTimes(1);
  });

  it("refuses the task before writing or enqueueing it when the run tree fails", async () => {
    const create = vi.fn(async () => {});
    const storage = storageWith(create);
    const service = createAgentService(
      storage,
      budgetDeps(),
      () => new Date("2026-12-19T12:00:00.000Z"),
      undefined,
      undefined,
      undefined,
      {
        runTree: {
          async create() {
            throw new Error("run authority refused the task");
          },
        },
        agentTypeOf: async () => "site_builder",
      },
    );

    await expect(
      service.create(
        ORG,
        {
          type: "generate_layout",
          prompt: "A prompt",
          input: { actorGrant: permissions[0] },
          registeredAgentId: AGENT_ID,
        },
        { actorType: "human", actorId: "user-1" },
      ),
    ).rejects.toThrow("run authority refused the task");
    expect(create).not.toHaveBeenCalled();
    expect(enqueueAgentTask).not.toHaveBeenCalled();
  });

  it("resolves the catalogue agent type for the run tree without a budget guard", async () => {
    const created: HandlerRunInput[] = [];
    const storage = storageWith(vi.fn(async () => {}));
    const service = createAgentService(
      storage,
      undefined,
      () => new Date("2026-12-19T12:00:00.000Z"),
      undefined,
      undefined,
      undefined,
      { runTree: recordingRunTree(created), agentTypeOf: async () => "site_builder" },
    );

    await service.create(
      ORG,
      {
        type: "generate_layout",
        prompt: "A prompt",
        input: { actorGrant: permissions[0] },
        registeredAgentId: AGENT_ID,
      },
      { actorType: "human", actorId: "user-1" },
    );

    expect(created[0]).toMatchObject({
      agentType: "site_builder",
      actor: {
        userId: "user-1",
        agent: { kind: "internal", id: "site_builder" },
      },
    });
  });
});
