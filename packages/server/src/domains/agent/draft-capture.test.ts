import { describe, expect, it, vi } from "vitest";
import { AgentGenerationInvalidError } from "../ai-generation/errors";
import type {
  AgentGenerationInput,
  AgentGenerationResult,
  AgentGenerationTarget,
} from "../ai-generation/ports";
import { createGenerateContentDraftHandler } from "./capabilities/definitions/generate-content-draft";
import { createGenerateLayoutDraftHandler } from "./capabilities/definitions/generate-layout-draft";
import { proposeOrRefuse } from "./capabilities/draft-policy";
import { createGenerateStateMachineDraftDefinition } from "./tool-definitions/generate-state-machine-draft";

/**
 * Generation tools propose, never write (F1).
 *
 * On `13b0ca44` these three tools called `runtime.define`, `layout.create` and `content.create` directly.
 * The tools no longer take those services at all (the type is the guard: there is no writer to call), so these
 * cases pin the observable half: a sink produces a draft proposal, and a missing sink produces a refusal rather
 * than a fallback write.
 *
 * F4 (D4) moved the generation behind `AIPipeline.generateDraft`, which validates the proposal with the applier's own
 * validator and retries once. The doubles below run the tool's validator, exactly as the real pipeline does, so these
 * cases still prove the F1 property (a draft or a refusal, never a write) on the path that actually runs.
 */
const artifacts = { push: vi.fn(), list: vi.fn(() => []) };
const tokens = { add: vi.fn(), total: vi.fn(() => 0) };

const PROPOSAL_TARGET: AgentGenerationTarget = "layout";

/** A pipeline double: validates the proposal, then returns it (or throws what the real pipeline would). */
function pipelineReturning(proposal: unknown, failures = 0, failureTokens = 0) {
  const generateDraft = vi.fn(
    async (
      _orgId: string,
      target: AgentGenerationTarget,
      input: AgentGenerationInput,
    ): Promise<AgentGenerationResult> => {
      void PROPOSAL_TARGET;
      const verdict = await input.validate(proposal);
      if (!verdict.ok || failures > 0) {
        throw new AgentGenerationInvalidError(
          target,
          verdict.ok ? ["refused"] : verdict.problems,
          2,
          failureTokens,
        );
      }
      return {
        generationId: "g1",
        model: "m",
        tokens: 7,
        attempts: 1,
        mode: "live",
        proposal,
      };
    },
  );
  return { generateDraft };
}

describe("generateStateMachineDraft", () => {
  const definition = {
    name: "receipt-flow",
    initial: "idle",
    states: { idle: { on: { start: { target: "done" } } }, done: { final: true } },
  };

  it("reports an aggregate draft instead of defining one", async () => {
    const drafts = vi.fn(async () => ({ id: "draft-1" }));
    const aiPipeline = pipelineReturning(definition);
    const tool = createGenerateStateMachineDraftDefinition(
      { aiPipeline, artifacts, tokens, drafts },
      "org-1",
    );

    const result = await tool.execute?.(
      { stateMachineType: "receipt-flow", description: "when an order is paid, send a receipt" },
      {} as never,
    );

    expect(drafts).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "aggregate_type",
        payload: expect.objectContaining({ name: "receipt-flow" }),
      }),
    );
    expect(result).toMatchObject({ draftId: "draft-1", kind: "aggregate_type", status: "draft" });
    // The artifact names the draft, never a document: apply is what produces the aggregate.
    const artifact = artifacts.push.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(artifact).toMatchObject({ kind: "aggregate_type", draftId: "draft-1" });
    expect(artifact).not.toHaveProperty("documentId");
  });

  it("refuses instead of writing live when no sink is wired", async () => {
    const aiPipeline = pipelineReturning(definition);
    const tool = createGenerateStateMachineDraftDefinition(
      { aiPipeline, artifacts, tokens },
      "org-1",
    );
    const result = await tool.execute?.(
      { stateMachineType: "receipt-flow", description: "d" },
      {} as never,
    );
    expect(result).toEqual({ proposed: false, reason: "draft_sink_unavailable" });
    // No model call either: the tool knows it cannot record a proposal before it spends anything.
    expect(aiPipeline.generateDraft).not.toHaveBeenCalled();
  });

  it("proposes nothing when the graph the model returned cannot be defined (D4)", async () => {
    const drafts = vi.fn(async () => ({ id: "draft-1" }));
    // `initial` names a state that does not exist: exactly what the engine`s own validator refuses.
    const aiPipeline = pipelineReturning({
      name: "broken",
      initial: "missing",
      states: { idle: {} },
    });
    const tool = createGenerateStateMachineDraftDefinition(
      { aiPipeline, artifacts, tokens, drafts },
      "org-1",
    );
    const result = await tool.execute?.(
      { stateMachineType: "broken", description: "d" },
      {} as never,
    );
    expect(result).toMatchObject({ proposed: false, reason: "invalid_output" });
    expect(drafts).not.toHaveBeenCalled();
  });

  it("charges tokens from a refused proposal to the run", async () => {
    const drafts = vi.fn(async () => ({ id: "draft-1" }));
    const spent = { add: vi.fn(), total: vi.fn(() => 0) };
    const tool = createGenerateStateMachineDraftDefinition(
      {
        aiPipeline: pipelineReturning({ name: "broken", initial: "missing", states: {} }, 1, 9),
        artifacts,
        tokens: spent,
        drafts,
      },
      "org-1",
    );
    const result = await tool.execute?.(
      { stateMachineType: "broken", description: "d" },
      {} as never,
    );
    expect(result).toMatchObject({ proposed: false, reason: "invalid_output", attempts: 2 });
    expect(spent.add).toHaveBeenCalledWith(9);
  });
});

describe("generateLayoutDraft", () => {
  const HERO_SPEC = {
    root: "main",
    elements: {
      main: {
        type: "Hero",
        props: {
          title: "Pottery classes",
          subtitle: null,
          ctaText: null,
          imageAlt: null,
          image: null,
          ctaAction: null,
        },
      },
    },
  };

  it("proposes the spec rather than creating a layout", async () => {
    const drafts = vi.fn(async () => ({ id: "draft-2" }));
    const handler = createGenerateLayoutDraftHandler(
      {
        aiPipeline: pipelineReturning({
          root: "main",
          elements: {
            main: {
              type: "StackBase",
              props: { direction: "column", gap: 16, align: "stretch" },
              children: ["title"],
            },
            title: {
              type: "TextBase",
              props: { content: "A hero", variant: "h1", align: "left" },
            },
          },
        }),
        artifacts,
        tokens,
        drafts,
      },
      "org-1",
    );

    const result = await handler({ prompt: "a hero", templateName: "hero" });

    expect(drafts).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "layout",
        payload: expect.objectContaining({ operation: "create", templateName: "hero" }),
      }),
    );
    expect(result).toMatchObject({ draftId: "draft-2", kind: "layout" });
  });

  it("proposes nothing for a spec the layout validator refuses — the reviewer never sees it (D4)", async () => {
    const drafts = vi.fn(async () => ({ id: "draft-2" }));
    const handler = createGenerateLayoutDraftHandler(
      {
        // `elements` is an array: exactly what the create route's `validateSpec` refuses.
        aiPipeline: pipelineReturning({ root: "r", elements: [] }),
        artifacts,
        tokens,
        drafts,
      },
      "org-1",
    );
    const result = await handler({ prompt: "a hero", templateName: "hero" });
    expect(result).toMatchObject({ proposed: false, reason: "invalid_output" });
    expect(drafts).not.toHaveBeenCalled();
  });

  it("builds the prompt and surface allowlist from the tenant's enabled extensions", async () => {
    const drafts = vi.fn(async () => ({ id: "draft-hero" }));
    const pipeline = pipelineReturning(HERO_SPEC);
    const handler = createGenerateLayoutDraftHandler(
      {
        aiPipeline: pipeline,
        artifacts,
        tokens,
        drafts,
        enabledExtensions: async () => ["commerce"],
      },
      "org-1",
    );

    const result = await handler({ prompt: "a pottery landing page", templateName: "pottery" });

    expect(result).toMatchObject({ draftId: "draft-hero", kind: "layout" });
    const input = pipeline.generateDraft.mock.calls[0]?.[2];
    expect(input?.systemPrompt).toContain("Hero");
    expect(input?.systemPrompt).toContain("ProductGrid");
    expect(drafts).toHaveBeenCalledOnce();
  });

  it("refuses a component from an extension the tenant has not enabled", async () => {
    const drafts = vi.fn(async () => ({ id: "draft-hero" }));
    const handler = createGenerateLayoutDraftHandler(
      {
        aiPipeline: pipelineReturning(HERO_SPEC),
        artifacts,
        tokens,
        drafts,
        enabledExtensions: async () => [],
      },
      "org-1",
    );

    const result = (await handler({
      prompt: "a pottery landing page",
      templateName: "pottery",
    })) as Record<string, unknown>;

    expect(result).toMatchObject({ proposed: false, reason: "invalid_output" });
    expect(result.problems).toEqual(
      expect.arrayContaining([expect.stringContaining('block type "Hero"')]),
    );
    expect(drafts).not.toHaveBeenCalled();
  });

  it("charges tokens from a refused layout proposal to the run", async () => {
    const drafts = vi.fn(async () => ({ id: "draft-2" }));
    const spent = { add: vi.fn(), total: vi.fn(() => 0) };
    const handler = createGenerateLayoutDraftHandler(
      {
        aiPipeline: pipelineReturning({ root: "r", elements: [] }, 1, 12),
        artifacts,
        tokens: spent,
        drafts,
      },
      "org-1",
    );

    const result = await handler({ prompt: "a hero", templateName: "hero" });
    expect(result).toMatchObject({ proposed: false, reason: "invalid_output", attempts: 2 });
    expect(spent.add).toHaveBeenCalledWith(12);
  });
});

describe("generateContentDraft", () => {
  it("can propose a notification template through the same content path", async () => {
    const drafts = vi.fn(async () => ({ id: "draft-3" }));
    const handler = createGenerateContentDraftHandler(
      {
        aiPipeline: pipelineReturning({ subject: "Thanks!" }),
        artifacts,
        tokens,
        drafts,
      },
      "org-1",
    );

    const result = await handler({
      prompt: "a receipt email",
      contentType: "notification-email",
      kind: "template",
    });

    expect(drafts).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "template",
        payload: expect.objectContaining({ contentType: "notification-email" }),
      }),
    );
    expect(result).toMatchObject({ draftId: "draft-3", kind: "template" });
  });

  it("carries the locale into the proposal when one is named (F4 §5.6)", async () => {
    const drafts = vi.fn(async () => ({ id: "draft-4" }));
    const handler = createGenerateContentDraftHandler(
      { aiPipeline: pipelineReturning({ title: "Bonjour" }), artifacts, tokens, drafts },
      "org-1",
    );
    const result = await handler({
      prompt: "write the about page",
      contentType: "page",
      locale: "fr-CA",
    });
    expect(drafts).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({ locale: "fr-CA", contentType: "page" }),
      }),
    );
    expect(result).toMatchObject({ locale: "fr-CA" });
  });
});

describe("proposeOrRefuse", () => {
  it("charges tokens from a refused proposal to the run", async () => {
    const spent = { add: vi.fn(), total: vi.fn(() => 0) };
    const result = await proposeOrRefuse({
      deps: { tokens: spent, artifacts, drafts: vi.fn(async () => ({ id: "unused" })) },
      run: async () => {
        throw new AgentGenerationInvalidError("translation", ["bad"], 2, 13);
      },
      kind: "content",
      summary: "Translate an entry",
      toPayload: () => ({ operation: "update" }),
      artifactKind: "content",
      artifactLabel: "page@fr-CA",
    });

    expect(result).toMatchObject({
      proposed: false,
      reason: "invalid_output",
      attempts: 2,
      problems: ["bad"],
    });
    expect(spent.add).toHaveBeenCalledWith(13);
  });
});
