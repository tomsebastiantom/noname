import type { AgentExecuteOptions, AgentExecutor } from "./tools";

/**
 * Two executors, one contract: the native loop owns orchestrate runs, the legacy pipeline owns the
 * single-shot generators. Dispatch is on `handles()` (SRV-EX-02), not a type tag in the router.
 */
export function createCompositeAgentExecutor(deps: {
  legacy: AgentExecutor;
  native: AgentExecutor;
}): AgentExecutor {
  const { legacy, native } = deps;

  return {
    // The union, so a type neither executor declares is visible as such rather than silently defaulting to legacy.
    handles: (type) => legacy.handles(type) || native.handles(type),
    async execute(orgId, type, prompt, input, options?: AgentExecuteOptions) {
      const executor = native.handles(type) ? native : legacy;
      return executor.execute(orgId, type, prompt, input, options);
    },
  };
}
