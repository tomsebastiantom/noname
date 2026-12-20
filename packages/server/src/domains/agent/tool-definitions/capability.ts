import { randomUUID } from "node:crypto";
import { ContractError } from "../../../kernel/errors/domain-error";
import { invokeCapabilityForRun } from "../../capabilities";
import { type FirstSliceAgentToolId, firstSliceCatalogueForRun } from "../capabilities/first-slice";
import type { AgentToolDeps, AgentToolScope } from "../tool-deps";
import { defineAgentTool } from "./definition";

function refusal(toolId: string, reason: string, status?: number) {
  return {
    allowed: false,
    denied: true,
    reason,
    tool: toolId,
    ...(status !== undefined ? { status } : {}),
  };
}

/**
 * AR-C2a: the framework-neutral definition of one first-slice capability tool.
 *
 * Name/description/JSON schema come from the B2 run-local capability catalogue and execution goes
 * through the single `invokeCapabilityForRun` seam. The tool is the same definition for the Mastra
 * fallback adapter and for the native loop's capability toolset; the native loop adds its
 * authority-failure abort/trace mapping around the seam result (AR-C1), it does not reimplement
 * the handler or authorization tail.
 */
export function createCapabilityToolDefinition(
  toolId: FirstSliceAgentToolId,
  deps: AgentToolDeps,
  scope: AgentToolScope,
) {
  const { registry, entries } = firstSliceCatalogueForRun(deps, scope);
  const entry = entries[toolId];
  const definition = registry.definition(entry.capabilityName);
  if (!definition?.tool?.description) {
    throw new ContractError(`agent capability ${entry.capabilityName}`, [
      `is missing from the run-local catalogue for tool ${toolId}`,
    ]);
  }
  return defineAgentTool({
    id: toolId,
    description: definition.tool.description,
    inputSchema: entry.schema,
    effect:
      definition.effect === "read" ? "read" : definition.effect === "apply" ? "apply" : "propose",
    execute: async (args: unknown) => {
      const taskId = scope.runContext?.taskId;
      if (!taskId) return refusal(toolId, "missing_agent_context");
      const runtime = deps.capabilities;
      if (!runtime?.resolveRun) return refusal(toolId, "capability_runtime_unavailable");
      const resolved = await runtime.resolveRun({ orgId: scope.orgId, taskId });
      if (!resolved) return refusal(toolId, "run_authority_unavailable");
      const result = await invokeCapabilityForRun(
        registry,
        {
          orgId: scope.orgId,
          actor: resolved.actor,
          run: resolved.run,
          name: entry.capabilityName,
          input: args,
          requestId: randomUUID(),
          ...(definition.kind === "command" ? { deriveIdempotencyKey: true } : {}),
        },
        runtime,
      );
      if (result.ok) return result.result;
      if (result.denial.reason === "resource authorization failed" && entry.authorizationRefusal) {
        return entry.authorizationRefusal(args);
      }
      return refusal(toolId, result.denial.reason ?? "capability_denied", result.denial.status);
    },
  });
}
