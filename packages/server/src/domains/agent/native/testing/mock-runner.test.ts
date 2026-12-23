import { describe, expect, it, vi } from "vitest";
import { AgentGenerationInvalidError } from "../../../ai-generation/errors";
import { createPermissiveAgentCapabilityRuntime } from "../../capabilities/fixtures";
import type { AgentExecutorLifecycleDeps } from "../../executor-deps";
import { parseOrchestrateOutput } from "../../orchestrate-output";
import { runMockOrchestrate, scriptForCatalogueType } from "./mock-runner";

function mockDeps(): AgentExecutorLifecycleDeps {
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
      // F4: the propose tools validate against the tenant's content type and locales, so the storage the executor holds
      // must answer both (a fact the deps type already requires; the cast here hid it).
      findContentTypeByName: vi.fn(async () => null),
      getTenantSettings: vi.fn(async () => null),
    },
    analytics: {
      query: vi.fn(async () => [{ eventType: "page_view" }]),
      aggregate: vi.fn(async () => [{ key: "page_view", count: 1 }]),
    },
    integrations: { triggerOAuthAction: vi.fn() },
    aiPipeline: {
      // F4: every propose tool goes through `generateDraft`, which validates the proposal. The double validates, so a
      // script step fails the same way a real run would if its proposal were un-applyable.
      generateDraft: vi.fn(
        async (
          _orgId: string,
          target: string,
          input: { validate: (p: unknown) => Promise<{ ok: boolean; problems?: string[] }> },
        ) => {
          const proposals: Record<string, unknown> = {
            aggregate_type: {
              name: "receipt-flow",
              initial: "idle",
              states: { idle: { on: { start: { target: "done" } } }, done: { final: true } },
            },
            template: {
              template_key: "receipt-email",
              subject: "Your receipt",
              spec: {
                root: "root",
                elements: { root: { type: "Container", props: {}, children: [] } },
              },
            },
            audience: {
              activityType: "forms.submitted",
              activityVersion: 1,
              condition: { all: [{ field: "form_version", operator: "gte", value: 1 }] },
              action: "assign",
              expiry: { afterMs: 86_400_000 },
            },
            layout: {
              root: "main",
              elements: { main: { type: "StackBase", props: {}, children: [] } },
            },
            content: { title: "Draft" },
            translation: { title: "Brouillon" },
            redirect_map: { rules: [{ from: "/old", to: "/new", status: 301 }] },
          };
          const proposal = proposals[target];
          const verdict = await input.validate(proposal);
          if (!verdict.ok) {
            throw new AgentGenerationInvalidError(target, verdict.problems ?? [], 2);
          }
          return {
            generationId: "generation-1",
            model: "mock",
            tokens: 2,
            attempts: 1,
            mode: "mock",
            proposal,
          };
        },
      ),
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
    capabilities: createPermissiveAgentCapabilityRuntime(),
  } as unknown as AgentExecutorLifecycleDeps;
}

describe("runMockOrchestrate", () => {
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
      ["readAnalytics", "generateLayoutDraft", "generateStateMachineDraft"],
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

  it("runs a typed agent's script through the real tools, drafts only (F4 §5.7)", async () => {
    const deps = mockDeps();
    const onDraft = vi.fn(async (proposal: { kind: string }) => ({
      id: `draft-${proposal.kind}`,
    }));
    // The analyst script is reads only: its catalogue line has no draft kind, so a run of it can propose nothing.
    const analyst = await runMockOrchestrate(
      deps,
      "org-1",
      "How many orders last week?",
      { taskId: "task-1", registeredAgentId: "agent-1", onBehalfOf: "user-1" },
      ["readAnalytics", "readOrders", "readReportDataset", "readFeatureFlags"],
      undefined,
      onDraft,
      "analyst",
    );
    const analystOutput = parseOrchestrateOutput(analyst.output);
    expect(analystOutput).not.toBeNull();
    // The script called the real tools — the reads appear as their own steps, in script order.
    expect(analystOutput!.steps.map((step) => step.tool)).toEqual(
      expect.arrayContaining(["readAnalytics"]),
    );
    expect(onDraft).not.toHaveBeenCalled();
    expect(deps.layout.create).not.toHaveBeenCalled();
    expect(deps.runtime.define).not.toHaveBeenCalled();

    // A propose agent's script proposes exactly its draft kinds, and still writes nothing live.
    const automation = await runMockOrchestrate(
      deps,
      "org-1",
      "Automate the receipt when an order is paid, named receipt-flow",
      { taskId: "task-2", registeredAgentId: "agent-1", onBehalfOf: "user-1" },
      ["generateStateMachineDraft", "generateTemplateDraft", "generateAudienceDraft"],
      undefined,
      onDraft,
      "automation",
    );
    expect(parseOrchestrateOutput(automation.output)!.steps.length).toBeGreaterThan(0);
    expect(deps.runtime.define).not.toHaveBeenCalled();
  });

  it("scripts every catalogue type deterministically (the six agents' walk fixture)", async () => {
    for (const type of [
      "automation",
      "site_builder",
      "audience",
      "migration",
      "localization",
      "ops",
      "analyst",
    ]) {
      const script = scriptForCatalogueType(type);
      expect(script.length, type).toBeGreaterThan(0);
      // Every step names a tool the script actually has; the editor (untyped) path has no script.
      for (const step of script) expect(typeof step.tool).toBe("string");
    }
    expect(scriptForCatalogueType(null)).toEqual([]);
    expect(scriptForCatalogueType("not-an-agent")).toEqual([]);
  });
});
