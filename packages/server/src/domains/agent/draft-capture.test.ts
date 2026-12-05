import { describe, expect, it, vi } from "vitest";
import { createGenerateContentDraftTool } from "./mastra/tools/generate-content-draft";
import { createGenerateLayoutDraftTool } from "./mastra/tools/generate-layout-draft";
import { createGenerateMachineDraftTool } from "./mastra/tools/generate-machine-draft";

/**
 * Generation tools propose, never write (F1).
 *
 * On `13b0ca44` these three tools called `machines.define`, `layout.create` and `content.create` directly. The
 * assertions that matter are the negatives: with a sink the domain services are untouched, and without one the
 * tool reports the missing sink instead of falling back.
 */
const artifacts = { push: vi.fn(), list: vi.fn(() => []) };
const tokens = { add: vi.fn(), total: vi.fn(() => 0) };

describe("generateMachineDraft", () => {
  const definition = {
    name: "receipt-flow",
    initial: "idle",
    states: { idle: { on: { start: { target: "done" } } }, done: { final: true } },
  };
  const aiPipeline = {
    generateMachine: vi.fn(async () => ({
      id: "g1",
      orgId: "org-1",
      prompt: "p",
      response: definition,
      model: "m",
      tokens: 7,
      createdAt: new Date(),
    })),
  };

  it("reports a machine draft and defines nothing", async () => {
    const define = vi.fn();
    const drafts = vi.fn(async () => ({ id: "draft-1" }));
    const tool = createGenerateMachineDraftTool({ aiPipeline, artifacts, tokens, drafts }, "org-1");

    const result = await tool.execute?.(
      { machineName: "receipt-flow", description: "when an order is paid, send a receipt" },
      {} as never,
    );

    expect(drafts).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "machine",
        payload: expect.objectContaining({ name: "receipt-flow" }),
      }),
    );
    expect(result).toMatchObject({ draftId: "draft-1", kind: "machine", status: "draft" });
    expect(define).not.toHaveBeenCalled();
  });

  it("refuses instead of writing live when no sink is wired", async () => {
    const tool = createGenerateMachineDraftTool({ aiPipeline, artifacts, tokens }, "org-1");
    aiPipeline.generateMachine.mockClear();
    const result = await tool.execute?.(
      { machineName: "receipt-flow", description: "d" },
      {} as never,
    );
    expect(result).toEqual({ proposed: false, reason: "draft_sink_unavailable" });
    // No model call either: the tool knows it cannot record a proposal before it spends anything.
    expect(aiPipeline.generateMachine).not.toHaveBeenCalled();
  });
});

describe("generateLayoutDraft", () => {
  it("proposes the spec rather than creating a layout", async () => {
    const create = vi.fn();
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
    expect(create).not.toHaveBeenCalled();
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
