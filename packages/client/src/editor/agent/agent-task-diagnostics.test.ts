import { describe, expect, it } from "vitest";
import {
  inferFailurePhaseFromError,
  resolveAgentTaskDiagnostics,
  shortTaskId,
} from "./agent-task-diagnostics";

/**
 * The classifier answers "which stage", never "what a person reads".
 *
 * It used to return English sentences ("LLM planner (inferred)") that the failure panel rendered directly, so the
 * wording lived in the logic — untranslatable and un-editable per store. These cases pin the codes and the fact that
 * a guessed executor/queue is *marked* rather than spelled out in the value.
 */
describe("inferFailurePhaseFromError", () => {
  it("returns a code per stage", () => {
    expect(inferFailurePhaseFromError("the live collaboration apply failed")).toBe("layoutCollab");
    expect(inferFailurePhaseFromError("401 from openai")).toBe("llmPlanner");
    expect(inferFailurePhaseFromError("orchestrate agent tasks are disabled")).toBe(
      "orchestratorDisabled",
    );
    expect(inferFailurePhaseFromError("boom")).toBe("orchestrator");
  });

  it("returns no phase when there is no error", () => {
    expect(inferFailurePhaseFromError(null)).toBeUndefined();
    expect(inferFailurePhaseFromError("   ")).toBeUndefined();
  });
});

describe("resolveAgentTaskDiagnostics", () => {
  it("reports values and marks the guessed ones instead of typing the marker", () => {
    const diagnostics = resolveAgentTaskDiagnostics({ error: "401 from openai", output: null });

    expect(diagnostics).toEqual({
      phase: "llmPlanner",
      rawError: "401 from openai",
      traceId: undefined,
      executor: "mastra",
      queue: "agent",
      executorInferred: true,
      queueInferred: true,
    });
    // The words a person sees are the label bundle's; nothing here is a sentence.
    expect(JSON.stringify(diagnostics)).not.toMatch(/\(inferred\)/);
  });

  it("does not mark what the orchestrator reported itself", () => {
    const diagnostics = resolveAgentTaskDiagnostics({
      error: null,
      output: { diagnostics: { phase: "server-phase", executor: "mastra", queue: "agent" } },
    });

    expect(diagnostics.executorInferred).toBe(false);
    expect(diagnostics.queueInferred).toBe(false);
    // A phase this client did not classify is data and is passed through untouched.
    expect(diagnostics.phase).toBe("server-phase");
  });
});

describe("shortTaskId", () => {
  it("shortens only long ids", () => {
    expect(shortTaskId("abc")).toBe("abc");
    expect(shortTaskId("0123456789abcdef")).toBe("01234567…");
  });
});
