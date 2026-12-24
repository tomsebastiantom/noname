import { capabilityToolDescriptor } from "@noname/verticals";
import { DomainError } from "../../../kernel/errors/domain-error";
import {
  FIRST_SLICE_AGENT_TOOL_IDS,
  type FirstSliceAgentToolId,
  firstSliceCatalogueForRun,
} from "../capabilities/first-slice";
import type { AgentCapabilityRuntime } from "../capabilities/runtime";
import { executeCapabilityTool } from "../tool-definitions/capability";
import { type AgentToolDefinition, formatIssueMessage } from "../tool-definitions/definition";
import type { AgentToolDeps, AgentToolScope } from "../tool-deps";
import "../tool-definitions/modules";
import { isAgentRunFatalError } from "../run-fatal";
import { buildRunToolDefinitions } from "../tool-definitions/registry";
import { requiresHumanApproval } from "../tool-guards";
import type { LoopTool, LoopToolEffect, LoopToolOutcome } from "./loop";

/**
 * AR-C1/AR-C2 capability-derived tools for the native loop (synthesis C-9/C-11, AR-B2).
 *
 * The tool's name/description/JSON schema come from the framework-free B2 run-local capability
 * catalogue. Execution calls `executeCapabilityTool` (the single capability outcome policy); the
 * loop receives its `result`/`denied`/`error`/`abort` outcome directly, preserving the AR-C1
 * authority-failure abort semantics. No handler is called directly, no context/deps value can
 * come from the model, and the capability's `authorize`/idempotency/live-revocation tail is the
 * same one HTTP/MCP use.
 */

export interface NativeCapabilityToolset {
  tools: LoopTool[];
  /** Capability names for the run-grant check before model calls. */
  capabilityNames: string[];
  /** Allowlist entries the native loop cannot serve. */
  unsupportedTools: string[];
}

export function createNativeCapabilityTools(input: {
  deps: AgentToolDeps;
  scope: AgentToolScope;
  invocation?: AgentCapabilityRuntime;
  allowedTools: readonly string[];
}): NativeCapabilityToolset {
  const catalogue = firstSliceCatalogueForRun(input.deps, input.scope);
  const tools: LoopTool[] = [];
  const capabilityNames: string[] = [];
  const unsupportedTools: string[] = [];
  const firstSlice = new Set<string>(FIRST_SLICE_AGENT_TOOL_IDS);

  for (const toolId of input.allowedTools) {
    if (!firstSlice.has(toolId)) {
      unsupportedTools.push(toolId);
      continue;
    }
    const typedToolId = toolId as FirstSliceAgentToolId;
    const entry = catalogue.entries[typedToolId];
    if (!entry) {
      unsupportedTools.push(toolId);
      continue;
    }
    const definition = catalogue.registry.definition(entry.capabilityName);
    const toolDescriptor = definition?.tool;
    if (!definition || !toolDescriptor?.description) {
      unsupportedTools.push(toolId);
      continue;
    }
    const schema = entry.schema;
    const effect: LoopToolEffect =
      definition.effect === "read" ? "read" : definition.effect === "apply" ? "apply" : "propose";
    capabilityNames.push(entry.capabilityName);

    tools.push({
      name: toolId,
      description: toolDescriptor.description,
      inputSchema: toolDescriptor.inputSchema as Record<string, unknown>,
      capabilityName: entry.capabilityName,
      exposure: definition.exposure,
      effect,
      // The effect table is the one policy: proposals are auto, real effects need a per-call decision.
      approval: requiresHumanApproval(toolId) ? "human" : "none",
      validate(args: unknown) {
        const parsed = schema.safeParse(args);
        if (!parsed.success) {
          return { ok: false, message: formatIssueMessage(parsed.error) };
        }
        return { ok: true, value: parsed.data };
      },
      async execute(args: unknown): Promise<LoopToolOutcome> {
        return executeCapabilityTool({
          toolId: typedToolId,
          deps: input.deps,
          scope: input.scope,
          ...(input.invocation ? { invocation: input.invocation } : {}),
          args,
        });
      },
    });
  }

  return {
    tools,
    capabilityNames: [...new Set(capabilityNames)].sort(),
    unsupportedTools,
  };
}

function loopEffectOf(definition: AgentToolDefinition): LoopToolEffect {
  return definition.effect === "read"
    ? "read"
    : definition.effect === "apply"
      ? "apply"
      : "propose";
}

/**
 * Adapt one framework-neutral converted tool definition into the native loop's validated
 * `LoopTool`. `capabilityName` is the tool id for trace metadata only; the executor computes the
 * capability authority names from capability-derived tools, never from converted legacy tools.
 */
function toNativeLegacyTool(definition: AgentToolDefinition): LoopTool {
  const schema = definition.inputSchema;
  const descriptor = capabilityToolDescriptor(definition.description, schema);
  return {
    name: definition.id,
    description: definition.description,
    inputSchema: descriptor.inputSchema,
    capabilityName: definition.id,
    exposure: "internal",
    effect: loopEffectOf(definition),
    approval: requiresHumanApproval(definition.id) ? "human" : "none",
    validate(args: unknown) {
      const parsed = schema.safeParse(args);
      if (!parsed.success) {
        return { ok: false, message: formatIssueMessage(parsed.error) };
      }
      return { ok: true, value: parsed.data };
    },
    async execute(args: unknown): Promise<LoopToolOutcome> {
      try {
        const result = await definition.execute(args);
        return { kind: "result", result };
      } catch (cause) {
        // Accounting/I/O/policy failures inside tool-called model calls fail the run closed; they are
        // never redacted into a model-visible tool error (review round 1 P1-3).
        if (isAgentRunFatalError(cause)) throw cause;
        // Handler failure is a fixed/redacted model-visible tool error; the native loop never
        // forwards raw provider/storage messages to the model.
        return {
          kind: "error",
          error: {
            type: cause instanceof DomainError ? cause.code : "tool_execution_failed",
            message: "The tool failed while executing",
          },
        };
      }
    },
  };
}

export interface NativeRunToolset {
  tools: LoopTool[];
  /** Tool ids that are capability-derived (governed by the A1 run snapshot and grant re-check). */
  capabilityTools: Set<string>;
  /** Canonical capability names present in this run's capability-derived toolset. */
  capabilityNames: string[];
  /** Allowlist entries no converted tool can serve (the composition resolves these away). */
  unsupportedTools: string[];
}

/**
 * AR-C2: build the native loop's full tool surface from the converted definition registry.
 *
 * Converted legacy tools are framework-neutral definitions; the five first-slice tools are built
 * from the B2 capability catalogue through `createNativeCapabilityTools` and execute via the
 * shared `executeCapabilityTool` policy with AR-C1 authority-failure abort semantics. Legacy
 * definitions are requested with capability ids omitted, so every tool is built exactly once.
 */
export function createNativeTools(input: {
  deps: AgentToolDeps;
  scope: AgentToolScope;
  invocation?: AgentCapabilityRuntime;
  agentType: string | null;
  allowedTools: readonly string[];
}): NativeRunToolset {
  const definitions = buildRunToolDefinitions(input.deps, input.scope, input.agentType, {
    includeCapability: false,
  });
  const tools: LoopTool[] = [];
  const capabilityTools = new Set<string>();
  const capabilityNames: string[] = [];
  const unsupportedTools: string[] = [];
  const capabilityIds: string[] = [];
  const firstSlice = new Set<string>(FIRST_SLICE_AGENT_TOOL_IDS);

  for (const toolId of input.allowedTools) {
    if (firstSlice.has(toolId)) {
      capabilityIds.push(toolId);
      continue;
    }
    const definition = definitions[toolId];
    if (!definition) {
      unsupportedTools.push(toolId);
      continue;
    }
    tools.push(toNativeLegacyTool(definition));
  }

  if (capabilityIds.length > 0) {
    const capability = createNativeCapabilityTools({
      deps: input.deps,
      scope: input.scope,
      ...(input.invocation ? { invocation: input.invocation } : {}),
      allowedTools: capabilityIds,
    });
    for (const tool of capability.tools) {
      tools.push(tool);
      capabilityTools.add(tool.name);
    }
    capabilityNames.push(...capability.capabilityNames);
    unsupportedTools.push(...capability.unsupportedTools);
  }

  return {
    tools,
    capabilityTools,
    capabilityNames: [...new Set(capabilityNames)].sort(),
    unsupportedTools: [...new Set(unsupportedTools)],
  };
}
