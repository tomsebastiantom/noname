import { randomUUID } from "node:crypto";
import type { ToolsInput } from "@mastra/core/agent";
import { createTool } from "@mastra/core/tools";
import type { z } from "zod";
import { ContractError } from "../../../kernel/errors/domain-error";
import type { CapabilityDefinition, CapabilityRegistry } from "../../capabilities";
import { invokeCapabilityForRun } from "../../capabilities";
import type { AgentRunContext } from "../context";
import type { AgentCapabilityRuntime } from "./runtime";

/**
 * AR-B2: derive one Mastra tool from a domain-owned capability definition.
 *
 * The tool is intentionally thin: id, description and schema come from the capability contract;
 * `execute` resolves the stored run/actor and calls `invokeCapabilityForRun`, so the extension
 * gate, run-authority snapshot, live revocation, command idempotency, resource authorization
 * and audit are the shared capability tail â€” not a second implementation beside it.
 *
 * The adapter is the only production Mastra path for the first-slice tools. The handler runs
 * under the capability seam and receives the already-bound per-run deps (draft sink, artifact
 * collector, token meter, agent run context) through the run-local catalogue; none of those are
 * model-visible arguments.
 */
export interface CapabilityDerivedToolInput {
  /** The legacy agent catalogue tool id (`readDocument`, ...), preserved. */
  toolId: string;
  /** The canonical capability name the seam authorizes (`documents.read`, ...). */
  capabilityName: string;
  /** The same Zod input schema used to generate the capability's `tool.inputSchema`. */
  schema: z.ZodType;
  /** The definition resolved from the run-local capability registry. */
  definition: CapabilityDefinition;
  /** The run-local registry passed to the seam (never the global HTTP/MCP registry). */
  registry: CapabilityRegistry;
  /** Deployment capability dependencies, including the stored-run resolver. */
  invocation?: AgentCapabilityRuntime;
  orgId: string;
  runContext: AgentRunContext | null;
  /**
   * Map a seam authorization denial (the capability's `authorize` hook) back to the legacy
   * model-visible refusal shape, without caching the denial.
   */
  authorizationRefusal?: (input: unknown) => Record<string, unknown>;
}

function refusal(toolId: string, reason: string, status?: number) {
  return {
    allowed: false,
    denied: true,
    reason,
    tool: toolId,
    ...(status !== undefined ? { status } : {}),
  };
}

export function createCapabilityDerivedTool(input: CapabilityDerivedToolInput): ToolsInput[string] {
  const description = input.definition.tool?.description;
  if (!description) {
    throw new ContractError(`agent capability ${input.capabilityName}`, [
      "has no agent-facing tool descriptor",
    ]);
  }
  return createTool({
    id: input.toolId,
    description,
    inputSchema: input.schema,
    execute: async (args: unknown) => {
      const taskId = input.runContext?.taskId;
      if (!taskId) return refusal(input.toolId, "missing_agent_context");
      const runtime = input.invocation;
      if (!runtime?.resolveRun) return refusal(input.toolId, "capability_runtime_unavailable");
      const resolved = await runtime.resolveRun({ orgId: input.orgId, taskId });
      if (!resolved) return refusal(input.toolId, "run_authority_unavailable");

      const result = await invokeCapabilityForRun(
        input.registry,
        {
          orgId: input.orgId,
          actor: resolved.actor,
          run: resolved.run,
          name: input.capabilityName,
          input: args,
          requestId: randomUUID(),
          // Proposals are commands: the shared seam derives a key bound to run + actor +
          // capability + args, so an identical retried tool call replays the first result instead
          // of creating a second draft. Reads are queries and never touch the idempotency store.
          ...(input.definition.kind === "command" ? { deriveIdempotencyKey: true } : {}),
        },
        runtime,
      );
      if (result.ok) return result.result;
      if (result.denial.reason === "resource authorization failed" && input.authorizationRefusal) {
        return input.authorizationRefusal(args);
      }
      return refusal(
        input.toolId,
        result.denial.reason ?? "capability_denied",
        result.denial.status,
      );
    },
  });
}
