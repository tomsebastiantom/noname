import { describe, expect, it, vi } from "vitest";
import { createCompositeAgentExecutor } from "./composite-executor";
import type { AgentExecutor } from "./tools";

/**
 * `SRV-EX-02`: the composite routes on what an executor **declares**, not on a type tag it has to know.
 *
 * The native loop is the only orchestrate executor (AR-C2); the legacy pipeline handles the rest.
 * These pin the contract: the composite asks `handles()`, and unknown types fall through to the
 * legacy executor explicitly.
 */
function executor(name: string, types: readonly string[]): AgentExecutor {
  return {
    handles: (type) => types.includes(type),
    execute: vi.fn(async () => ({ output: { by: name }, model: name, tokens: 0 })),
  };
}

describe("composite executor dispatch", () => {
  it("sends orchestrate runs to native and generator types to legacy", async () => {
    const legacy = executor("legacy", ["generate_layout"]);
    const native = executor("native", ["orchestrate"]);
    const composite = createCompositeAgentExecutor({ legacy, native });

    await composite.execute("org-1", "orchestrate", "p", {});
    await composite.execute("org-1", "generate_layout", "p", {});

    expect(native.execute).toHaveBeenCalledTimes(1);
    expect(legacy.execute).toHaveBeenCalledTimes(1);
  });

  it("knows the union of what its executors handle", () => {
    const composite = createCompositeAgentExecutor({
      legacy: executor("legacy", ["generate_layout"]),
      native: executor("native", ["orchestrate"]),
    });

    expect(composite.handles("orchestrate")).toBe(true);
    expect(composite.handles("generate_layout")).toBe(true);
    expect(composite.handles("something_new")).toBe(false);
  });

  it("routes a type neither declares to legacy, which answers for unknowns", async () => {
    const legacy = executor("legacy", []);
    const composite = createCompositeAgentExecutor({
      legacy,
      native: executor("native", ["orchestrate"]),
    });

    await composite.execute("org-1", "mystery", "p", {});

    expect(legacy.execute).toHaveBeenCalledTimes(1);
  });
});
