import type { AgentExecutor } from "./tools";

/**
 * Two executors, one contract: Mastra handles what it declares, the legacy pipeline handles the rest.
 *
 * This used to be `type === "orchestrate"` — a tag the composite had to know, so every new Mastra-handled type meant editing the router as well
 * as the executor (SRV-EX-02). It now dispatches on `handles()`.
 */
export function createCompositeAgentExecutor(deps: {
  legacy: AgentExecutor;
  mastra: AgentExecutor;
}): AgentExecutor {
  const { legacy, mastra } = deps;

  return {
    // The union, so a type neither executor declares is visible as such rather than silently defaulting to legacy.
    handles: (type) => legacy.handles(type) || mastra.handles(type),
    async execute(orgId, type, prompt, input, options) {
      const executor = mastra.handles(type) ? mastra : legacy;
      return executor.execute(orgId, type, prompt, input, options);
    },
  };
}
