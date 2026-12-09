import { describe, expect, it, vi } from "vitest";
import { createGenerateAggregateTypeDraftTool } from "./mastra/tools/generate-aggregate-type-draft";
import { createGenerateContentDraftTool } from "./mastra/tools/generate-content-draft";
import { createGenerateLayoutDraftTool } from "./mastra/tools/generate-layout-draft";

/**
 * Generation tools propose, never write (F1).
 *
 * On `13b0ca44` these three tools called `runtime.define`, `layout.create` and `content.create` directly.
 * The tools no longer take those services at all (the type is the guard: there is no writer to call), so these
 * cases pin the observable half: a sink produces a draft proposal, and a missing sink produces a refusal rather
 * than a fallback write.
 */
const artifacts = { push: vi.fn(), list: vi.fn(() => []) };
const tokens = { add: vi.fn(), total: vi.fn(() => 0) };

describe("generateAggregateTypeDraft", () => {
  const definition = {
    name: "receipt-flow",
    initial: "idle",
    states: { idle: { on: { start: { target: "done" } } }, done: { final: true } },
  };
  const aiPipeline = {
    generateAggregateType: vi.fn(async () => ({
      id: "g1",
      orgId: "org-1",
      prompt: "p",
      response: definition,
      model: "m",
      tokens: 7,
      createdAt: new Date(),
    })),
  };

  it("reports an aggregate draft instead of defining one", async () => {
    const drafts = vi.fn(async () => ({ id: "draft-1" }));
    const tool = createGenerateAggregateTypeDraftTool(
      { aiPipeline, artifacts, tokens, drafts },
      "org-1",
    );

    const result = await tool.execute?.(
      { aggregateType: "receipt-flow", description: "when an order is paid, send a receipt" },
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
    const tool = createGenerateAggregateTypeDraftTool({ aiPipeline, artifacts, tokens }, "org-1");
    aiPipeline.generateAggregateType.mockClear();
    const result = await tool.execute?.(
      { aggregateType: "receipt-flow", description: "d" },
      {} as never,
    );
    expect(result).toEqual({ proposed: false, reason: "draft_sink_unavailable" });
    // No model call either: the tool knows it cannot record a proposal before it spends anything.
    expect(aiPipeline.generateAggregateType).not.toHaveBeenCalled();
  });
});

describe("generateLayoutDraft", () => {
  it("proposes the spec rather than creating a layout", async () => {
    const drafts = vi.fn(async () => ({ id: "draft-2" }));
    const tool = createGenerateLayoutDraftTool(
      {
        aiPipeline: {
          generateLayout: vi.fn(async () => ({
            id: "g2",
            orgId: "org-1",
            prompt: "p",
            response: { root: "r", elements: {} },
            model: "m",
            tokens: 3,
            createdAt: new Date(),
          })),
        },
        artifacts,
        tokens,
        drafts,
      },
      "org-1",
    );

    const result = await tool.execute?.({ prompt: "a hero", templateName: "hero" }, {} as never);

    expect(drafts).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "layout",
        payload: expect.objectContaining({ operation: "create", templateName: "hero" }),
      }),
    );
    expect(result).toMatchObject({ draftId: "draft-2", kind: "layout" });
  });
});

describe("generateContentDraft", () => {
  it("can propose a notification template through the same content path", async () => {
    const drafts = vi.fn(async () => ({ id: "draft-3" }));
    const tool = createGenerateContentDraftTool(
      {
        aiPipeline: {
          generateContent: vi.fn(async () => ({
            id: "g3",
            orgId: "org-1",
            prompt: "p",
            response: { subject: "Thanks!" },
            model: "m",
            tokens: 2,
            createdAt: new Date(),
          })),
        },
        artifacts,
        tokens,
        drafts,
      },
      "org-1",
    );

    const result = await tool.execute?.(
      { prompt: "a receipt email", contentType: "notification-email", kind: "template" },
      {} as never,
    );

    expect(drafts).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "template",
        payload: expect.objectContaining({ contentType: "notification-email" }),
      }),
    );
    expect(result).toMatchObject({ draftId: "draft-3", kind: "template" });
  });
});
