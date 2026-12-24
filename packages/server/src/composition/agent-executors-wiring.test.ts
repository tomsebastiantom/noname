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

import { createAgentExecutorsForServer } from "./agent-executors";

describe("AR-C1/AR-C2 executor composition wiring (LLM RFC)", () => {
  it("wires the native executor with the llm runtime seams and no old budget authority", () => {
    const credentialResolver = { resolve: async () => ({ ok: true as const, credentials: [] }) };
    const resolveRunSelection = async () => ({
      model: { providerId: "prov-1", modelId: "model-1" },
      credentialId: null,
      funding: "platform" as const,
    });
    const assertAttemptAdmission = vi.fn(async () => undefined);
    const recordUsage = vi.fn(async () => undefined);
    const llm = {
      credentialResolver,
      resolveRunSelection,
      assertAttemptAdmission,
      recordUsage,
    };
    createAgentExecutorsForServer({
      db: {} as never,
      taskStorage: {} as never,
      llm: llm as never,
      toolDeps: {} as never,
      env: {},
    });
    const deps = mocks.createNativeAgentExecutor.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(deps).toEqual(
      expect.objectContaining({
        gateway: expect.any(Object),
        resolveRunSelection,
        assertAttemptAdmission,
        recordUsage,
        budgetLedger: expect.any(Object),
      }),
    );
    // The old tenant-settings budget policy deps are gone from the native executor.
    expect(deps).not.toHaveProperty("budget");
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
});
