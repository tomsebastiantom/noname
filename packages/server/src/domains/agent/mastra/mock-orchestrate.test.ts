import { afterEach, describe, expect, it, vi } from "vitest";
import type { MastraExecutorDeps } from "./executor";
import { runMockOrchestrate } from "./mock-orchestrate";
import { parseOrchestrateOutput } from "./orchestrate-output";

function mockDeps(): MastraExecutorDeps {
  return {
    secrets: { resolveLlmApiKey: vi.fn(async () => null) },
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
    },
    analytics: {
      query: vi.fn(async () => [{ eventType: "page_view" }]),
      aggregate: vi.fn(async () => [{ key: "page_view", count: 1 }]),
    },
    integrations: { triggerOAuthAction: vi.fn() },
    aiPipeline: {
      generateLayout: vi.fn(async () => ({
        id: "g1",
        orgId: "org-1",
        prompt: "p",
        response: { type: "container", children: [] },
        model: "mock",
        tokens: 3,
        createdAt: new Date(),
      })),
      generateContent: vi.fn(async () => ({
        id: "g2",
        orgId: "org-1",
        prompt: "p",
        response: { title: "Draft" },
        model: "mock",
        tokens: 2,
        createdAt: new Date(),
      })),
      generateAggregateType: vi.fn(async () => ({
        id: "g3",
        orgId: "org-1",
        prompt: "p",
        response: {
          name: "flow",
          initial: "idle",
          states: { idle: { on: { go: { target: "done" } } }, done: { final: true } },
        },
        model: "mock",
        tokens: 2,
        createdAt: new Date(),
      })),
    },
    layout: {
      create: vi.fn(async () => ({
        id: "layout-1",
        key: "orchestrate-hero",
        status: "draft",
      })),
    },
    content: {
      create: vi.fn(async () => ({
        id: "content-1",
        type: "page",
        status: "draft",
      })),
    },
    runtime: {
      define: vi.fn(async (_orgId, def) => def),
    },
  } as unknown as MastraExecutorDeps;
}

describe("runMockOrchestrate", () => {
  afterEach(() => {
    delete process.env.MASTRA_ORCHESTRATE_MOCK;
  });

  it("proposes drafts and writes no live state (F1)", async () => {
    const deps = mockDeps();
    const onDraft = vi.fn(async (proposal: { kind: string }) => ({
      id: `draft-${proposal.kind}`,
    }));
    const result = await runMockOrchestrate(
      deps,
      "org-1",
      "Automate the receipt when an order is paid, named receipt-flow",
      {
        taskId: "task-1",
        registeredAgentId: "agent-1",
        onBehalfOf: "user-1",
      },
      ["readAnalytics", "generateLayoutDraft", "generateAggregateTypeDraft"],
      undefined,
      onDraft,
    );

    const output = parseOrchestrateOutput(result.output);
    expect(output).not.toBeNull();
    expect(output!.steps.length).toBeGreaterThanOrEqual(3);
    expect(output!.artifacts.length).toBeGreaterThanOrEqual(2);
    expect(result.model).toBe("mock-orchestrate");
    // The proposal is the product of the run: a layout and an aggregate, both as drafts.
    expect(onDraft).toHaveBeenCalledWith(expect.objectContaining({ kind: "layout" }));
    expect(onDraft).toHaveBeenCalledWith(expect.objectContaining({ kind: "aggregate_type" }));
    // Round-2 review: an artifact carries `draftId` and no `documentId` until apply produces one.
    for (const artifact of output!.artifacts) {
      expect(artifact.draftId).toMatch(/^draft-/);
      expect(artifact).not.toHaveProperty("documentId");
    }
    // On the parent this mock called layout.create directly; that is the live write F1 removes.
    expect(deps.layout.create).not.toHaveBeenCalled();
    expect(deps.runtime.define).not.toHaveBeenCalled();
  });

  it("reports a missing draft sink instead of falling back to a live write", async () => {
    const deps = mockDeps();
    const result = await runMockOrchestrate(
      deps,
      "org-1",
      "Draft a hero layout",
      { taskId: "task-1", registeredAgentId: "agent-1", onBehalfOf: "user-1" },
      ["generateLayoutDraft"],
      undefined,
      undefined,
    );

    const output = parseOrchestrateOutput(result.output);
    expect(output!.artifacts).toHaveLength(0);
    expect(deps.layout.create).not.toHaveBeenCalled();
  });
});
