import { describe, expect, it, vi } from "vitest";
import { createCompositeAgentExecutor } from "../composite-executor";
import type { AgentExecutor } from "../tools";
import { nativeLoopSelectionFromEnv, shouldUseNativeLoop } from "./selection";

function executor(name: string, types: readonly string[]): AgentExecutor {
  return {
    handles: (type) => types.includes(type),
    execute: vi.fn(async () => ({ output: { by: name }, model: name, tokens: 0 })),
  };
}

describe("AR-C1 native loop selection", () => {
  it("defaults to the first-slice types, untyped runs and an explicit allowlist", () => {
    const selection = nativeLoopSelectionFromEnv({});
    expect(selection).toEqual({
      enabled: true,
      agentTypes: ["site_builder", "localization"],
      includeUntyped: true,
    });
    expect(
      shouldUseNativeLoop(selection, {
        type: "orchestrate",
        input: {
          agentType: "site_builder",
          allowedTools: ["readDocument", "readContentInventory", "generateLayoutDraft"],
        },
      }),
    ).toBe(true);
    expect(
      shouldUseNativeLoop(selection, {
        type: "orchestrate",
        input: { agentType: "localization", allowedTools: ["readDocument"] },
      }),
    ).toBe(true);
    expect(
      shouldUseNativeLoop(selection, {
        type: "orchestrate",
        input: { allowedTools: ["readContentInventory"] },
      }),
    ).toBe(true);
  });

  it("fails over to Mastra for other types, missing allowlists, other tools and the off switch", () => {
    const selection = nativeLoopSelectionFromEnv({});
    expect(
      shouldUseNativeLoop(selection, {
        type: "orchestrate",
        input: { agentType: "analyst", allowedTools: ["readDocument"] },
      }),
    ).toBe(false);
    expect(
      shouldUseNativeLoop(selection, {
        type: "orchestrate",
        input: { agentType: "site_builder", allowedTools: ["patchLayoutDraft"] },
      }),
    ).toBe(false);
    expect(
      shouldUseNativeLoop(selection, {
        type: "orchestrate",
        input: { agentType: "site_builder" },
      }),
    ).toBe(false);
    expect(
      shouldUseNativeLoop(selection, {
        type: "generate_layout",
        input: { agentType: "site_builder", allowedTools: ["readDocument"] },
      }),
    ).toBe(false);
    expect(
      shouldUseNativeLoop(selection, {
        type: "orchestrate",
        input: { agentType: "site_builder", allowedTools: [] },
      }),
    ).toBe(true);
    expect(
      shouldUseNativeLoop(nativeLoopSelectionFromEnv({ AGENT_NATIVE_LOOP: "off" }), {
        type: "orchestrate",
        input: { agentType: "site_builder", allowedTools: ["readDocument"] },
      }),
    ).toBe(false);
  });

  it("reads the type list and the untyped flag from the environment", () => {
    expect(
      nativeLoopSelectionFromEnv({
        AGENT_NATIVE_LOOP_AGENT_TYPES: "site_builder, migration",
        AGENT_NATIVE_LOOP_UNTYPED: "false",
      }),
    ).toEqual({ enabled: true, agentTypes: ["site_builder", "migration"], includeUntyped: false });
    expect(
      nativeLoopSelectionFromEnv({ AGENT_NATIVE_LOOP_AGENT_TYPES: "none" }).agentTypes,
    ).toEqual([]);
  });

  it("routes one declared type to the native executor only when the predicate matches", async () => {
    const legacy = executor("legacy", ["generate_layout"]);
    const mastra = executor("mastra", ["orchestrate"]);
    const native = executor("native", ["orchestrate"]);
    const selection = nativeLoopSelectionFromEnv({});
    const composite = createCompositeAgentExecutor({
      legacy,
      mastra,
      native,
      useNative: (request) => shouldUseNativeLoop(selection, request),
    });

    await composite.execute("org-1", "orchestrate", "p", {
      agentType: "site_builder",
      allowedTools: ["readDocument"],
    });
    await composite.execute("org-1", "orchestrate", "p", {
      agentType: "analyst",
      allowedTools: ["readDocument"],
    });
    await composite.execute("org-1", "generate_layout", "p", {});

    expect(native.execute).toHaveBeenCalledTimes(1);
    expect(mastra.execute).toHaveBeenCalledTimes(1);
    expect(legacy.execute).toHaveBeenCalledTimes(1);
    expect(composite.handles("orchestrate")).toBe(true);
  });
});
