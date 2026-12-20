import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMastraExecutor, type MastraExecutorDeps } from "./executor";
import { parseOrchestrateOutput } from "./orchestrate-output";

/** The executor's collaborators, shared by every case so one fixture cannot drift from another. */
function baseExecutorDeps(layoutCreate: ReturnType<typeof vi.fn>): MastraExecutorDeps {
  // A fake that implements the methods these runs actually call: the executor deps are a wide surface (storage,
  // analytics, the pipeline) and a fixture that reimplemented all of it would be a second definition of the ports.
  return {
    approvals: { approvedTools: vi.fn(async () => ["generateLayoutDraft"]) },
    secrets: {
      resolveLlmApiKey: vi.fn(async () => null),
    },
    authorization: {
      check: vi.fn(async () => true),
      grant: vi.fn(),
      revoke: vi.fn(),
      listDirectUserEditors: vi.fn(async () => []),
      listDirectUserPublishers: vi.fn(async () => []),
      listRelationTuples: vi.fn(async () => []),
    },
    documents: {
      findDocumentById: vi.fn(async () => null),
      findCollectionIdBySlug: vi.fn(async () => null),
      findCollectionSlug: vi.fn(async () => null),
      listDocuments: vi.fn(async () => []),
      recordDocumentOp: vi.fn(async () => ({ serverVersion: 1 })),
    },
    analytics: {
      query: vi.fn(async () => []),
      aggregate: vi.fn(async () => []),
    },
    integrations: {
      triggerOAuthAction: vi.fn(async () => ({ ok: true })),
    },
    aiPipeline: {
      generateLayout: vi.fn(async () => ({
        id: "gen-1",
        orgId: "org-1",
        prompt: "hero",
        response: { type: "container", children: [] },
        model: "mock",
        tokens: 10,
        createdAt: new Date(),
      })),
      generateContent: vi.fn(),
      generateAggregateType: vi.fn(),
    },
    layout: {
      create: layoutCreate,
      update: vi.fn(),
      get: vi.fn(async () => null),
    },
    content: { create: vi.fn(), updateById: vi.fn() },
    runtime: { define: vi.fn() },
    layoutCollabRooms: {
      getSpec: vi.fn(async () => ({ root: "", elements: {} })),
      applySpec: vi.fn(async (_orgId, _id, spec) => spec),
      flushPersist: vi.fn(async () => undefined),
      broadcastAgentTask: vi.fn(),
    },
  } as unknown as MastraExecutorDeps;
}

const generateMock = vi.fn();

vi.mock("@mastra/core/agent", () => ({
  Agent: class {
    generate = generateMock;
  },
}));

describe("createMastraExecutor", () => {
  beforeEach(() => {
    generateMock.mockReset();
    process.env.AGENT_ORCHESTRATE_ENABLED = "true";
  });

  it("returns structured orchestrate output with step timeline and artifacts", async () => {
    generateMock.mockResolvedValue({
      text: "Review the checkout hero draft.",
      finishReason: "stop",
      usage: { totalTokens: 42 },
      steps: [
        {
          toolResults: [
            {
              toolName: "readAnalytics",
              args: { limit: 5 },
              result: { eventCount: 2 },
            },
            {
              toolName: "generateLayoutDraft",
              args: { templateName: "checkout-hero" },
              result: { layoutId: "layout-1" },
            },
          ],
        },
      ],
    });

    const layoutCreate = vi.fn(async () => ({
      id: "layout-1",
      key: "checkout-hero",
      status: "draft",
    }));

    const baseDeps = baseExecutorDeps(layoutCreate);
    const executor = createMastraExecutor(baseDeps);

    const result = await executor.execute("org-1", "orchestrate", "Improve checkout", {
      taskId: "task-1",
      registeredAgentId: "agent-1",
      agentSlug: "demo",
      onBehalfOf: "user-1",
    });

    const output = parseOrchestrateOutput(result.output);
    expect(output).not.toBeNull();
    expect(output!.summary).toContain("checkout hero");
    expect(output!.steps.length).toBeGreaterThanOrEqual(2);
    expect(output!.stoppedReason).toBe("completed");
    expect(result.tokens).toBeGreaterThanOrEqual(42);
    // SRV-EX-09: the same run, judged against a ceiling it exceeded, reports why it stopped.
    const ceilingExecutor = createMastraExecutor({
      ...baseDeps,
      budget: {
        policy: async () => ({
          runCeiling: 10,
          monthlyBudget: 1000,
          warnAtPercent: 80,
          inflightOnExhaustion: "stop" as const,
        }),
      },
    });
    const capped = await ceilingExecutor.execute("org-1", "orchestrate", "Improve checkout", {
      taskId: "task-1",
      registeredAgentId: "agent-1",
      agentSlug: "demo",
      onBehalfOf: "user-1",
    });
    const cappedOutput = parseOrchestrateOutput(capped.output);
    expect(cappedOutput?.stoppedReason).toBe("token_ceiling");
    // The run's spend is reported even though the model wrote its own summary; the synthetic text is only a fallback for an empty summary.
    expect(capped.tokens).toBeGreaterThan(10);

    expect(generateMock).toHaveBeenCalledWith(
      "Improve checkout",
      expect.objectContaining({
        maxSteps: expect.any(Number),
        activeTools: expect.arrayContaining(["readAnalytics", "generateLayoutDraft"]),
      }),
    );
  });

  it("rejects non-orchestrate task types", async () => {
    // Same fixture rule as `baseExecutorDeps`: a fake with the methods this path calls, cast to the wide port.
    const executor = createMastraExecutor({
      secrets: {
        resolveLlmApiKey: vi.fn(async () => null),
      },
      authorization: {
        check: vi.fn(async () => true),
        grant: vi.fn(),
        revoke: vi.fn(),
        listDirectUserEditors: vi.fn(async () => []),
        listDirectUserPublishers: vi.fn(async () => []),
        listRelationTuples: vi.fn(async () => []),
      },
      documents: {
        findDocumentById: vi.fn(async () => null),
        findCollectionIdBySlug: vi.fn(async () => null),
        findCollectionSlug: vi.fn(async () => null),
        listDocuments: vi.fn(async () => []),
        recordDocumentOp: vi.fn(async () => ({ serverVersion: 1 })),
      },
      analytics: { query: vi.fn(), aggregate: vi.fn() },
      integrations: { triggerOAuthAction: vi.fn() },
      aiPipeline: {
        generateLayout: vi.fn(),
        generateContent: vi.fn(),
        generateAggregateType: vi.fn(),
      },
      layout: { create: vi.fn(), update: vi.fn(), get: vi.fn(async () => null) },
      content: { create: vi.fn(), updateById: vi.fn() },
      runtime: { define: vi.fn() },
      layoutCollabRooms: {
        getSpec: vi.fn(async () => ({ root: "", elements: {} })),
        applySpec: vi.fn(async (_orgId, _id, spec) => spec),
        flushPersist: vi.fn(async () => undefined),
        broadcastAgentTask: vi.fn(),
      },
    } as unknown as MastraExecutorDeps);

    await expect(
      executor.execute("org-1", "generate_layout", "prompt", { taskId: "task-1" }),
    ).rejects.toThrow(/orchestrate/);
  });
  it("stops at a step boundary when the budget is gone under a stop policy (SRV-EX-09)", async () => {
    // The hook is the SDK's per-step callback; the test drives it the way Mastra would, with the org already over budget.
    generateMock.mockResolvedValue({
      text: "done",
      finishReason: "stop",
      usage: { totalTokens: 5 },
      steps: [],
    });
    const executor = createMastraExecutor({
      ...baseExecutorDeps(vi.fn()),
      budget: {
        policy: async () => ({
          runCeiling: 1_000_000,
          monthlyBudget: 100,
          warnAtPercent: 80,
          inflightOnExhaustion: "stop" as const,
        }),
        spendSince: async () => 250,
      },
    });

    await executor.execute("org-1", "orchestrate", "Improve checkout", { taskId: "task-1" });

    const options = generateMock.mock.calls.at(-1)?.[1] as { onStepFinish?: () => Promise<void> };
    expect(options.onStepFinish).toBeTypeOf("function");
    await expect(options.onStepFinish?.()).rejects.toThrow(/exhausted mid-run/);
  });

  it("lets the step pass when the tenant chose finish (SRV-EX-09)", async () => {
    generateMock.mockResolvedValue({
      text: "done",
      finishReason: "stop",
      usage: { totalTokens: 5 },
      steps: [],
    });
    const executor = createMastraExecutor({
      ...baseExecutorDeps(vi.fn()),
      budget: {
        policy: async () => ({
          runCeiling: 1_000_000,
          monthlyBudget: 100,
          warnAtPercent: 80,
          inflightOnExhaustion: "finish" as const,
        }),
        spendSince: async () => 250,
      },
    });

    await executor.execute("org-1", "orchestrate", "Improve checkout", { taskId: "task-1" });
    const options = generateMock.mock.calls.at(-1)?.[1] as { onStepFinish?: () => Promise<void> };

    // Both behaviours, asserted: the same spend and different policy produce different outcomes.
    await expect(options.onStepFinish?.()).resolves.toBeUndefined();
  });

  it("consumes a rejected guarded tool as a typed terminal outcome before any model call", async () => {
    const executor = createMastraExecutor({
      ...baseExecutorDeps(vi.fn()),
      approvals: {
        approvedTools: vi.fn(async () => []),
        rejectedTools: vi.fn(async () => ["generateLayoutDraft"]),
      },
    });
    await expect(
      executor.execute("org-1", "orchestrate", "Draft", {
        taskId: "task-1",
        allowedTools: ["generateLayoutDraft"],
      }),
    ).rejects.toMatchObject({ code: "AGENT_APPROVAL_REJECTED" });
    expect(generateMock).not.toHaveBeenCalled();
  });

  it("stops at a step boundary when the task row is no longer running", async () => {
    const executor = createMastraExecutor(baseExecutorDeps(vi.fn()));
    await expect(
      executor.execute(
        "org-1",
        "orchestrate",
        "Draft",
        { taskId: "task-1", allowedTools: ["generateLayoutDraft"] },
        { isCancelled: async () => true },
      ),
    ).rejects.toMatchObject({ code: "AGENT_CANCELLED" });
    expect(generateMock).not.toHaveBeenCalled();
  });

  it("aborts instead of parking when a concurrent cancel/timeout won the park CAS", async () => {
    const executor = createMastraExecutor({
      ...baseExecutorDeps(vi.fn()),
      approvals: { approvedTools: vi.fn(async () => []) },
      taskStatus: { parkForApproval: vi.fn(async () => false) },
    });
    await expect(
      executor.execute("org-1", "orchestrate", "Draft", {
        taskId: "task-1",
        allowedTools: ["generateLayoutDraft"],
      }),
    ).rejects.toMatchObject({ code: "AGENT_CANCELLED" });
    expect(generateMock).not.toHaveBeenCalled();
  });

  it("re-reads a rejection recorded during setup immediately before parking", async () => {
    const parkForApproval = vi.fn(async () => true);
    const rejectedTools = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(["generateLayoutDraft"]);
    const executor = createMastraExecutor({
      ...baseExecutorDeps(vi.fn()),
      approvals: { approvedTools: vi.fn(async () => []), rejectedTools },
      taskStatus: { parkForApproval },
    });
    await expect(
      executor.execute("org-1", "orchestrate", "Draft", {
        taskId: "task-1",
        allowedTools: ["generateLayoutDraft"],
      }),
    ).rejects.toMatchObject({ code: "AGENT_APPROVAL_REJECTED" });
    expect(parkForApproval).not.toHaveBeenCalled();
  });
});
