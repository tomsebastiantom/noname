import type { AgentExecuteOptions, AgentExecutor } from "./tools";

/**
 * Three executors, one contract: the native loop handles the first-slice selections its predicate
 * claims, Mastra handles what it declares, and the legacy pipeline handles the rest.
 *
 * This used to be `type === "orchestrate"` — a tag the composite had to know, so every new
 * Mastra-handled type meant editing the router as well as the executor (SRV-EX-02). It now
 * dispatches on `handles()`; AR-C1 adds an optional native executor whose predicate decides by
 * request (agent type + allowlist) so other agent types keep their existing executor unchanged.
 */
export function createCompositeAgentExecutor(deps: {
  legacy: AgentExecutor;
  mastra: AgentExecutor;
  native?: AgentExecutor;
  useNative?: (request: { type: string; input: Record<string, unknown> }) => boolean;
}): AgentExecutor {
  const { legacy, mastra, native, useNative } = deps;

  return {
    // The union, so a type neither executor declares is visible as such rather than silently defaulting to legacy.
    handles: (type) =>
      legacy.handles(type) || mastra.handles(type) || (native?.handles(type) ?? false),
    async execute(orgId, type, prompt, input, options?: AgentExecuteOptions) {
      if (native?.handles(type) && useNative?.({ type, input })) {
        return native.execute(orgId, type, prompt, input, options);
      }
      const executor = mastra.handles(type) ? mastra : legacy;
      return executor.execute(orgId, type, prompt, input, options);
    },
  };
}
