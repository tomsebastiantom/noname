import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createLegacyAgentExecutor: vi.fn(() => ({ handles: () => false, execute: vi.fn() })),
  createNativeAgentExecutor: vi.fn(() => ({ handles: () => false, execute: vi.fn() })),
  createCompositeAgentExecutor: vi.fn(() => ({ handles: () => true, execute: vi.fn() })),
}));

vi.mock("../domains/agent/legacy-executor", () => ({
  createLegacyAgentExecutor: mocks.createLegacyAgentExecutor,
}));
vi.mock("../domains/agent/native/executor", () => ({
  createNativeAgentExecutor: mocks.createNativeAgentExecutor,
}));
vi.mock("../domains/agent/composite-executor", () => ({
  createCompositeAgentExecutor: mocks.createCompositeAgentExecutor,
}));

import { createAgentBudgetExecutorDeps, createAgentExecutorsForServer } from "./agent-executors";

describe("AR-C1/AR-C2 executor composition wiring", () => {
  it("wire the native executor as the only orchestrate path with the tenant budget policy", () => {
    const budget = {
      policy: vi.fn(async () => ({
        runCeiling: 1234,
        monthlyBudget: 5000,
        warnAtPercent: 80,
        inflightOnExhaustion: "stop" as const,
      })),
      spendSince: vi.fn(async () => 0),
    };
    const llm = {
      credentialResolver: { resolve: async () => ({ ok: true as const, credentials: [] }) },
      resolveRunSelection: async () => ({
        model: { providerId: "prov-1", modelId: "model-1" },
        credentialId: null,
        funding: "platform" as const,
      }),
    };
    createAgentExecutorsForServer({
      db: {} as never,
      taskStorage: {} as never,
      llm,
      toolDeps: {} as never,
      budget,
      env: {},
    });
    expect(mocks.createNativeAgentExecutor).toHaveBeenCalledWith(
      expect.objectContaining({ budget }),
    );
    expect(mocks.createCompositeAgentExecutor).toHaveBeenCalledWith(
      expect.objectContaining({
        legacy: expect.any(Object),
        native: expect.any(Object),
      }),
    );
    const compositeDeps = mocks.createCompositeAgentExecutor.mock.calls[0]?.[0] as Record<
      string,
      unknown
    >;
    expect(Object.keys(compositeDeps).sort()).toEqual(["legacy", "native"]);
  });

  it("resolves the tenant budget policy and spend reader for the executor", async () => {
    const settings = {
      get: vi.fn(async () => ({ agentBudget: { runCeiling: 4321, monthlyBudget: 9000 } })),
    };
    const taskStorage = { sumTokensSince: vi.fn(async () => 12) };
    const deps = createAgentBudgetExecutorDeps({ tenantSettings: settings, taskStorage });
    const policy = await deps.policy("org-1");
    expect(policy.runCeiling).toBe(4321);
    expect(policy.monthlyBudget).toBe(9000);
    expect(await deps.spendSince?.("org-1", new Date(0))).toBe(12);
    expect(taskStorage.sumTokensSince).toHaveBeenCalledWith("org-1", new Date(0));
  });
});
