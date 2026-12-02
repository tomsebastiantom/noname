import { describe, expect, it, vi } from "vitest";
import { createCompositeAgentExecutor } from "./composite-executor";
import type { AgentExecutor } from "./tools";

/**
 * `SRV-EX-02`: the composite routes on what an executor **declares**, not on a type tag it has to know.
 *
 * It used to be `type === "orchestrate"`, so every type Mastra took on meant editing the router too. These pin the new contract: the
 * composite asks `handles()`, a type nobody declares does not silently fall through to legacy, and an executor that gains a type needs no
 * change here.
 */
function executor(name: string, types: readonly string[]): AgentExecutor {
  return {
    handles: (type) => types.includes(type),
    execute: vi.fn(async () => ({ output: { by: name }, model: name, tokens: 0 })),
  };
}

describe("composite executor dispatch", () => {
  it("sends a declared type to the executor that declares it", async () => {
    const legacy = executor("legacy", ["generate_layout"]);
    const mastra = executor("mastra", ["orchestrate"]);
    const composite = createCompositeAgentExecutor({ legacy, mastra });

    await composite.execute("org-1", "orchestrate", "p", {});
    await composite.execute("org-1", "generate_layout", "p", {});

    expect(mastra.execute).toHaveBeenCalledTimes(1);
    expect(legacy.execute).toHaveBeenCalledTimes(1);
  });

  it("knows the union of what its executors handle", () => {
    const composite = createCompositeAgentExecutor({
      legacy: executor("legacy", ["generate_layout"]),
      mastra: executor("mastra", ["orchestrate"]),
    });

    expect(composite.handles("orchestrate")).toBe(true);
    expect(composite.handles("generate_layout")).toBe(true);
    expect(composite.handles("something_new")).toBe(false);
  });

  it("routes a type neither declares to legacy, which answers for unknowns", async () => {
    // The legacy executor's switch has a default; that is the existing behaviour for an unknown type, and it stays explicit here.
    const legacy = executor("legacy", []);
    const composite = createCompositeAgentExecutor({
      legacy,
      mastra: executor("mastra", ["orchestrate"]),
    });

    await composite.execute("org-1", "mystery", "p", {});

    expect(legacy.execute).toHaveBeenCalledTimes(1);
  });
});
