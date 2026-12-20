import type { ToolsInput } from "@mastra/core/agent";
import { ContractError } from "../../../kernel/errors/domain-error";
import { createCapabilityDerivedTool } from "../capabilities/capability-tool";
import { type FirstSliceAgentToolId, firstSliceCatalogueForRun } from "../capabilities/first-slice";
import type { AgentToolDeps, AgentToolScope } from "./tools/registry";

/**
 * AR-C1: the Mastra adapter for a first-slice capability tool.
 *
 * Moved out of the framework-free `capabilities/first-slice.ts` so the run-local catalogue and its
 * definitions can be consumed by the native loop without loading `@mastra/core`. The native loop
 * builds its own LoopTool adapter from the same catalogue and still dispatches through
 * `invokeCapabilityForRun`; this file is the Mastra-only adapter.
 */
export function agentCapabilityTool(
  toolId: FirstSliceAgentToolId,
  deps: AgentToolDeps,
  scope: AgentToolScope,
): ToolsInput[string] {
  const { registry, entries } = firstSliceCatalogueForRun(deps, scope);
  const entry = entries[toolId];
  const definition = registry.definition(entry.capabilityName);
  if (!definition) {
    throw new ContractError(`agent capability ${entry.capabilityName}`, [
      `is missing from the run-local catalogue for tool ${toolId}`,
    ]);
  }
  return createCapabilityDerivedTool({
    toolId,
    capabilityName: entry.capabilityName,
    schema: entry.schema,
    definition,
    registry,
    invocation: deps.capabilities,
    orgId: scope.orgId,
    runContext: scope.runContext,
    ...(entry.authorizationRefusal ? { authorizationRefusal: entry.authorizationRefusal } : {}),
  });
}
